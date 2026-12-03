/**
 * 洛书 · clang AST JSON 解析器
 * 将 `clang -Xclang -ast-dump=json` 输出解析为符号 / 调用边 / 继承边。
 *
 * 关键事实（clang 18）：
 * - `loc.file` 与 `loc.line` 都是增量编码：仅当相对上一打印位置变化时才出现。
 *   解析时必须自维护 currentFile / currentLine。
 * - `referencedDecl` 是内联对象但只含 {id,kind,name,type}，**不含 mangledName**，
 *   必须通过两遍扫描建立 id -> USR 映射。
 * - 成员调用的 `referencedMemberDecl` 是 id 字符串（与 DeclRefExpr 的对象形式不同）。
 * - 直接调用：CallExpr.inner[0] 经 ImplicitCastExpr(FunctionToPointerDecay) 包裹
 *   DeclRefExpr{referencedDecl.kind=FunctionDecl}。
 * - 间接调用：inner[0] 的 DeclRefExpr 其 referencedDecl 为 VarDecl/ParmVarDecl/FieldDecl。
 */
import { readFileSync } from 'node:fs';
import type {
  CallEdge,
  InheritEdge,
  Linkage,
  ParamBinding,
  ParamMapping,
  DataFlow,
  DataFlowKind,
  Symbol,
  SymbolKind,
  UnresolvedCall,
  UnresolvedReason,
} from '@luoshu/core';

export interface PartialIndex {
  symbols: Symbol[];
  callEdges: CallEdge[];
  inheritEdges: InheritEdge[];
  /** C-01：未解析调用点（AST 侧可分类的间接调用/歧义调用） */
  unresolvedCalls: UnresolvedCall[];
  /** C-02：直接调用点的实参↔形参绑定 */
  paramBindings: ParamBinding[];
  /** C-03：过程内 def-use 行 */
  dataFlows: DataFlow[];
  /** C-06：全局操作表注册提示（初始化器里出现的函数引用） */
  entryHints: EntryHint[];
}

/** C-06 入口提示：文件级变量初始化器里的函数引用（如 socket 操作表 .sendmsg = rxrpc_sendmsg） */
export interface EntryHint {
  funcUsr?: string;
  funcName?: string;
  tableName: string;
  tableUsr?: string;
  field?: string;
  file: string;
  line: number;
}

interface RawLoc {
  offset?: number;
  file?: string;
  line?: number;
  col?: number;
  tokLen?: number;
  spellingLoc?: RawLoc;
  expansionLoc?: RawLoc;
  isMacroArgExpansion?: boolean;
}
interface RawRange {
  begin?: RawLoc;
  end?: RawLoc;
}
interface RawNode {
  id?: string;
  kind: string;
  name?: string;
  mangledName?: string;
  type?: { qualType?: string; desugaredQualType?: string };
  loc?: RawLoc;
  range?: RawRange;
  inner?: RawNode[];
  storageClass?: string;
  referencedDecl?: RawNode;
  referencedMemberDecl?: string;
  virtual?: boolean;
  pure?: boolean;
  isImplicit?: boolean;
  explicitlyDefaulted?: boolean;
  isUsed?: boolean;
  castKind?: string;
  tagUsed?: string;
  completeDefinition?: boolean;
  access?: string;
  bases?: Array<{ access?: string; type?: { qualType?: string }; writtenAccess?: string; virtual?: boolean }>;
  [k: string]: unknown;
}

const FUNCTION_KINDS = new Set(['FunctionDecl', 'CXXMethodDecl', 'CXXConstructorDecl', 'CXXDestructorDecl', 'CXXConversionDecl']);

/** 系统头文件判定：WSL/clang-18 下所有系统头都在 /usr/ 下 */
function isSystemFile(f: string): boolean {
  return f.startsWith('/usr/');
}

interface ClassInfo {
  key: string;
  name: string;
  qualifiedName: string;
}

/** 按字节偏移算行列（clang AST JSON 的 offset 是字节偏移，必须按字节建索引/切片） */
class LineIndex {
  private cache = new Map<string, number[] | null>();
  private buffers = new Map<string, Buffer | null>();
  /** 返回各行起始字节偏移（第 i 项 = 第 i+1 行起始偏移） */
  private indexOf(file: string): number[] | null {
    if (this.cache.has(file)) return this.cache.get(file)!;
    let starts: number[] | null = null;
    const buf = this.bufferOf(file);
    if (buf !== null) {
      starts = [0];
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 10) starts.push(i + 1);
      }
    }
    this.cache.set(file, starts);
    return starts;
  }
  /** 文件源码字节缓存（实参表达式文本用；非 ASCII 注释/字符串下字节偏移≠字符偏移） */
  private bufferOf(file: string): Buffer | null {
    if (this.buffers.has(file)) return this.buffers.get(file)!;
    let buf: Buffer | null = null;
    try {
      buf = readFileSync(file);
    } catch {
      buf = null;
    }
    this.buffers.set(file, buf);
    return buf;
  }
  lineCol(file: string, offset: number | undefined): { line: number; col: number } {
    if (offset === undefined) return { line: 1, col: 1 };
    const starts = this.indexOf(file);
    if (!starts) return { line: 1, col: offset + 1 };
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1 };
  }
  /** 按节点 range（字节偏移）截取源码文本 */
  slice(file: string, begin?: number, end?: number): string | undefined {
    if (begin === undefined || end === undefined || end <= begin) return undefined;
    const buf = this.bufferOf(file);
    if (buf === null) return undefined;
    return buf.subarray(begin, end).toString('utf8');
  }
}

class Parser {
  private tuFile: string;
  private currentFile: string;
  private currentLine = 1;
  private nsStack: string[] = [];
  private nsUsrStack: Array<string | undefined> = [];
  private classStack: ClassInfo[] = [];
  private inAnonNs = 0;
  private symbols: Symbol[] = [];
  private callEdges: CallEdge[] = [];
  private inheritEdges: InheritEdge[] = [];
  private unresolvedCalls: UnresolvedCall[] = [];
  private paramBindings: ParamBinding[] = [];
  private dataFlows: DataFlow[] = [];
  private entryHints: EntryHint[] = [];
  private dfSeen = new Set<string>();
  private dfExcluded = new Set<string>();
  private idToKey = new Map<string, string>();
  private idToSym = new Map<string, Symbol>();
  private classByQualified = new Map<string, string>();
  private classByName = new Map<string, string[]>();
  private lines = new LineIndex();
  private linkUsr = new Map<string, string>(); // 符号 usr -> 其静态链接文件名(用于去重)

  constructor(tuFile: string) {
    this.tuFile = tuFile;
    this.currentFile = tuFile;
  }

  /** 解析入口 */
  parse(root: RawNode): PartialIndex {
    this.collectSymbols(root, null);
    this.resolveTypedefChains();
    // 重置位置跟踪，第二遍独立扫描（loc 是增量编码）
    this.currentFile = this.tuFile;
    this.currentLine = 1;
    this.collectEdges(root, null);
    // 第三遍：过程内 def-use（C-03），独立重置位置跟踪
    this.currentFile = this.tuFile;
    this.currentLine = 1;
    this.collectDataFlows(root, null);
    // 第四遍：入口提示（C-06）——全局操作表初始化器里的函数引用
    this.currentFile = this.tuFile;
    this.currentLine = 1;
    this.collectEntryHints(root, null);
    return {
      symbols: this.symbols,
      callEdges: this.callEdges,
      inheritEdges: this.inheritEdges,
      unresolvedCalls: this.unresolvedCalls,
      paramBindings: this.paramBindings,
      dataFlows: this.dataFlows,
      entryHints: this.entryHints,
    };
  }

  // ---- 位置解析（处理 file/line 增量编码） ----
  private resolveLoc(loc?: RawLoc): { file: string; line: number; col: number } {
    if (loc?.file) this.currentFile = loc.file;
    if (loc?.line != null) this.currentLine = loc.line;
    return { file: this.currentFile, line: this.currentLine, col: loc?.col ?? 0 };
  }

  private endOf(node: RawNode, fallback: { file: string; line: number; col: number }): { line: number; col: number } {
    const end = node.range?.end;
    if (end?.offset != null) {
      return this.lines.lineCol(fallback.file, end.offset);
    }
    return { line: fallback.line, col: fallback.col + (node.loc?.tokLen ?? 0) };
  }

  private isInternal(storageClass?: string): boolean {
    return storageClass === 'static' || this.inAnonNs > 0;
  }

  private linkage(storageClass?: string): Linkage {
    if (this.isInternal(storageClass)) return 'internal';
    return 'external';
  }

  private qualifiedName(): string {
    const parts = [...this.nsStack, ...this.classStack.map((c) => c.name)];
    return parts.join('::');
  }

  private emit(sym: Symbol) {
    const existing = this.idToSym.get(sym.usr);
    if (existing) {
      // 声明与定义合并：声明侧保留虚/纯虚/签名/父类；定义侧更新位置与标志
      if (sym.isVirtual) existing.isVirtual = true;
      if (sym.isPureVirtual) existing.isPureVirtual = true;
      if (!existing.parentUsr && sym.parentUsr) existing.parentUsr = sym.parentUsr;
      if (!existing.signature && sym.signature) existing.signature = sym.signature;
      if (!existing.typeText && sym.typeText) existing.typeText = sym.typeText;
      if (!existing.mangledName && sym.mangledName) existing.mangledName = sym.mangledName;
      if (sym.isDefinition && !existing.isDefinition) {
        existing.isDefinition = true;
        existing.file = sym.file;
        existing.line = sym.line;
        existing.col = sym.col;
        existing.endLine = sym.endLine;
        existing.endCol = sym.endCol;
      }
      return;
    }
    this.symbols.push(sym);
    this.idToSym.set(sym.usr, sym);
  }

  private addSymbol(node: RawNode, kind: SymbolKind, loc: { file: string; line: number; col: number }, extra?: Partial<Symbol>): string {
    const name = node.name ?? '';
    const qname = this.qualifiedName();
    const qualifiedName = qname ? `${qname}::${name}` : name;
    const usr = extra?.usr ?? this.keyFor(node, kind, qualifiedName, loc.file);
    const sym: Symbol = {
      usr,
      name,
      qualifiedName,
      kind,
      file: loc.file,
      line: loc.line,
      col: loc.col,
      endLine: loc.line,
      endCol: loc.col,
      linkage: this.linkage(node.storageClass),
      mangledName: node.mangledName,
      isDefinition: this.hasBody(node) || node.completeDefinition === true || node.explicitlyDefaulted === true || node.init !== undefined,
      isImplicit: node.isImplicit,
      typeText: node.type?.qualType,
      isConst: false,
      storageClass: node.storageClass,
      ...(this.expandedFromMacro(node) ? { fromMacro: true } : {}),
      ...extra,
    };
    const end = this.endOf(node, loc);
    sym.endLine = end.line;
    sym.endCol = end.col;
    this.emit(sym);
    if (node.id) {
      this.idToKey.set(node.id, usr);
    }
    return usr;
  }

  /** 是否来自宏展开（ast-dump JSON 的 spellingLoc/expansionLoc 标记） */
  private expandedFromMacro(node: RawNode): boolean {
    const loc = node.loc;
    if (!loc) return false;
    return Boolean(loc.spellingLoc ?? loc.expansionLoc?.isMacroArgExpansion);
  }

  /** 生成稳定 USR */
  private keyFor(node: RawNode, kind: SymbolKind, qualifiedName: string, file: string): string {    const internal = this.isInternal(node.storageClass);
    switch (kind) {
      case 'Function':
      case 'Method':
      case 'Constructor':
      case 'Destructor': {
        if (node.mangledName) {
          return internal ? `${node.mangledName}@${file}` : node.mangledName;
        }
        // C 链接 / extern "C"：名字全局唯一
        return internal ? `C:${qualifiedName}@${file}` : `C:${qualifiedName}`;
      }
      case 'Variable': {
        if (internal && node.mangledName) return `${node.mangledName}@${file}`;
        return `var:${qualifiedName}`;
      }
      case 'Class':
      case 'Struct':
      case 'Union':
        return `cls:${qualifiedName}`;
      case 'Enum':
        return `enum:${qualifiedName}`;
      case 'EnumConstant':
        return `enum:${qualifiedName}`;
      case 'Typedef':
        return `alias:${qualifiedName}`;
      case 'Namespace':
        return `ns:${qualifiedName}`;
      default:
        return `${kind}:${qualifiedName}@${file}`;
    }
  }

  // ====================================================================
  // 第一遍：收集符号 + 继承边 + id->key 映射
  // ====================================================================
  private collectSymbols(node: RawNode, parentUsr: string | null): void {
    // 位置跟踪
    if (node.loc) this.resolveLoc(node.loc);

    const loc = { file: this.currentFile, line: this.currentLine, col: node.loc?.col ?? 0 };
    const kind = node.kind;

    // 系统头文件子树：跳过（但需继续跟踪 loc，故此处只跳符号不跳遍历）
    const inSystem = isSystemFile(loc.file);

    let childParentUsr: string | null = parentUsr;

    switch (kind) {
      case 'NamespaceDecl': {
        if (!node.name || node.name === '') this.inAnonNs++;
        this.nsStack.push(node.name ?? '');
        if (!inSystem && node.name) {
          const nsKey = this.addSymbol(node, 'Namespace', loc, {
            parentUsr: this.nsUsrStack[this.nsUsrStack.length - 1],
          });
          this.nsUsrStack.push(nsKey);
          childParentUsr = nsKey;
        } else {
          this.nsUsrStack.push(undefined);
        }
        break;
      }
      case 'CXXRecordDecl':
      case 'ClassTemplateSpecializationDecl':
      case 'ClassTemplatePartialSpecializationDecl': {
        if (node.name) {
          const tag = node.tagUsed;
          const sk: SymbolKind = tag === 'struct' ? 'Struct' : tag === 'union' ? 'Union' : 'Class';
          if (!inSystem) {
            const key = this.addSymbol(node, sk, loc, {
              parentUsr: this.nsUsrStack[this.nsUsrStack.length - 1],
            });
            const qname = this.symbols[this.symbols.length - 1].qualifiedName;
            const info: ClassInfo = { key, name: node.name, qualifiedName: qname };
            this.classByQualified.set(qname, key);
            const arr = this.classByName.get(node.name) ?? [];
            arr.push(key);
            this.classByName.set(node.name, arr);
            this.classStack.push(info);
            childParentUsr = key;
            // 继承边
            for (const b of node.bases ?? []) {
              const baseKey = this.resolveBase(b.type?.qualType ?? '');
              if (baseKey) {
                this.inheritEdges.push({
                  derivedUsr: key,
                  baseUsr: baseKey,
                  access: b.access ?? b.writtenAccess ?? 'public',
                  isVirtual: b.virtual,
                });
              }
            }
          } else {
            this.classStack.push({ key: '', name: node.name, qualifiedName: node.name });
          }
        }
        break;
      }
      case 'FunctionDecl':
      case 'CXXMethodDecl':
      case 'CXXConstructorDecl':
      case 'CXXDestructorDecl':
      case 'CXXConversionDecl': {
        const sk: SymbolKind =
          kind === 'CXXConstructorDecl' ? 'Constructor'
          : kind === 'CXXDestructorDecl' ? 'Destructor'
          : kind === 'CXXMethodDecl' || kind === 'CXXConversionDecl' ? 'Method'
          : 'Function';
        if (!inSystem) {
          const parent = this.classStack.length
            ? this.classStack[this.classStack.length - 1].key
            : this.nsUsrStack[this.nsUsrStack.length - 1];
          const key = this.addSymbol(node, sk, loc, {
            parentUsr: parent,
            isVirtual: this.isVirtualMethod(node),
            isPureVirtual: node.pure === true,
            isStaticMethod: node.storageClass === 'static',
            signature: `${node.name ?? ''}${node.type?.qualType ?? ''}`,
            signatureInfo: this.signatureInfoFor(node),
          });
          childParentUsr = key;
        }
        break;
      }
      case 'VarDecl': {
        // 文件作用域变量（类成员是 FieldDecl）；函数体内的 VarDecl 记为 LocalVariable 并挂到所属函数
        if (!inSystem) {
          const parentSym = parentUsr ? this.idToSym.get(parentUsr) : undefined;
          if (parentSym && isFunctionSym(parentSym)) {
            const name = node.name ?? '<anon>';
            const usr = `${parentUsr}#${name}@${loc.file}:${loc.line}:${loc.col}`;
            this.addSymbol(node, 'LocalVariable', loc, {
              usr,
              parentUsr: parentUsr ?? undefined,
              isConst: node.storageClass === 'const',
            });
          } else if (this.classStack.length === 0 && (!parentSym || parentSym.kind === 'Namespace')) {
            this.addSymbol(node, 'Variable', loc, {
              parentUsr: this.nsUsrStack[this.nsUsrStack.length - 1],
              isConst: node.storageClass === 'const',
              pointsToSet: this.varPointsTo(node),
            });
          }
        }
        break;
      }
      case 'FieldDecl': {
        const parent = this.classStack.length ? this.classStack[this.classStack.length - 1].key : undefined;
        if (!inSystem && parent) {
          const name = node.name ?? '<anon>';
          const qname = `${parent}::${name}`;
          this.addSymbol(node, 'Field', loc, { usr: qname, parentUsr: parent, isConst: !!node.storageClass });
        }
        break;
      }
      case 'ParmVarDecl': {
        if (!inSystem && parentUsr) {
          const name = node.name ?? '<anon>';
          const qname = `${parentUsr}#${name}`;
          this.addSymbol(node, 'Parameter', loc, { usr: qname, parentUsr });
        }
        break;
      }
      case 'EnumDecl': {
        if (!inSystem && node.name) {
          this.addSymbol(node, 'Enum', loc);
          this.classStack.push({ key: `enum:${node.name}`, name: node.name, qualifiedName: node.name });
        }
        break;
      }
      case 'EnumConstantDecl': {
        if (!inSystem) {
          this.addSymbol(node, 'EnumConstant', loc);
        }
        break;
      }
      case 'TypedefDecl':
      case 'TypeAliasDecl': {
        if (!inSystem && node.name) {
          this.addSymbol(node, 'Typedef', loc);
        }
        break;
      }      default:
        break;
    }

    // 递归
    for (const child of node.inner ?? []) {
      this.collectSymbols(child, childParentUsr);
    }

    // 弹栈
    switch (kind) {
      case 'NamespaceDecl':
        if (!node.name || node.name === '') this.inAnonNs--;
        this.nsStack.pop();
        this.nsUsrStack.pop();
        break;
      case 'CXXRecordDecl':
      case 'ClassTemplateSpecializationDecl':
      case 'ClassTemplatePartialSpecializationDecl':
        if (node.name) this.classStack.pop();
        break;
      case 'EnumDecl':
        if (node.name) this.classStack.pop();
        break;
      default:
        break;
    }
  }

  /** 方法是否虚：显式 virtual、pure，或带 override/final 属性（clang 对 override 不输出 virtual:true） */
  private isVirtualMethod(node: RawNode): boolean {    if (node.virtual === true || node.pure === true) return true;
    return (node.inner ?? []).some((c) => c.kind === 'OverrideAttr' || c.kind === 'FinalAttr');
  }

  /** 是否有函数体（CompoundStmt），用于区分声明与定义 */
  private hasBody(node: RawNode): boolean {
    return (node.inner ?? []).some((c) => c.kind === 'CompoundStmt');
  }

  private resolveBase(qualType: string): string | undefined {
    // 去掉模板实参、指针/引用、cv 限定
    const cleaned = qualType.replace(/<[^<>]*>/, '').replace(/[*&]/g, '').trim();
    if (!cleaned) return undefined;
    const byQualified = this.classByQualified.get(cleaned);
    if (byQualified) return byQualified;
    const byName = this.classByName.get(cleaned);
    if (byName && byName.length === 1) return byName[0];
    return byName?.[0];
  }

  /** C-05：函数签名规范化（形参类型/名称/是否变参） */
  private signatureInfoFor(node: RawNode): NonNullable<Symbol['signatureInfo']> {
    const params: NonNullable<Symbol['signatureInfo']>['params'] = [];
    for (const child of node.inner ?? []) {
      if (child.kind !== 'ParmVarDecl') continue;
      params.push({
        type: child.type?.qualType ?? '',
        name: child.name || undefined,
        ...(child.init !== undefined ? { hasDefault: true } : {}),
      });
    }
    return { params, variadic: /\.\.\./.test(node.type?.qualType ?? '') };
  }

  /** C-04：变量初始化器里能静态确定的函数目标（全局/静态函数指针、函数指针数组、结构体函数指针字段初始化） */
  private varPointsTo(node: RawNode): string[] | undefined {
    if (!node.inner?.length) return undefined;
    const out = new Set<string>();
    this.collectFunctionRefs(node.inner, out);
    return out.size ? [...out] : undefined;
  }

  private collectFunctionRefs(nodes: RawNode[], out: Set<string>): void {
    for (const n of nodes) {
      const ref = n.referencedDecl;
      if (ref && FUNCTION_KINDS.has(ref.kind)) {
        const byId = ref.id ? this.idToKey.get(ref.id) : undefined;
        if (byId) {
          out.add(byId);
          continue;
        }
        for (const sym of this.idToSym.values()) {
          if (isFunctionSym(sym) && sym.name === ref.name) {
            out.add(sym.usr);
            break;
          }
        }
        continue;
      }
      this.collectFunctionRefs(n.inner ?? [], out);
    }
  }

  /** C-05：为全部 typedef 符号补展开链（collectSymbols 结束后统一解析，避免前向引用漏链） */
  private resolveTypedefChains(): void {
    const underlyingOf = new Map<string, string>();
    for (const sym of this.idToSym.values()) {
      if (sym.kind === 'Typedef' && sym.typeText) underlyingOf.set(sym.name, sym.typeText);
    }
    for (const sym of this.idToSym.values()) {
      if (sym.kind !== 'Typedef') continue;
      const chain: string[] = [sym.name];
      let cursor = sym.typeText ?? '';
      for (let i = 0; i < 10 && cursor; i++) {
        chain.push(cursor);
        const next = underlyingOf.get(cursor.trim());
        if (next === undefined || chain.includes(next)) break;
        cursor = next;
      }
      sym.typedefChain = chain;
      sym.underlyingType = chain[chain.length - 1];
    }
  }

  // ====================================================================
  // 第二遍：收集调用边
  // ====================================================================
  private collectEdges(node: RawNode, callerUsr: string | null): void {
    if (node.loc) this.resolveLoc(node.loc);
    const loc = { file: this.currentFile, line: this.currentLine, col: node.loc?.col ?? 0 };

    let nextCaller: string | null = callerUsr;

    if (FUNCTION_KINDS.has(node.kind) && node.id) {
      const key = this.idToKey.get(node.id);
      if (key) nextCaller = key;
    }

    switch (node.kind) {
      case 'CallExpr':
      case 'CXXOperatorCallExpr': {
        if (callerUsr && !isSystemFile(loc.file)) {
          this.handleCall(node, callerUsr, loc);
        }
        break;
      }
      case 'CXXMemberCallExpr': {
        if (callerUsr && !isSystemFile(loc.file)) {
          this.handleMemberCall(node, callerUsr, loc);
        }
        break;
      }
      case 'CXXConstructExpr':
      case 'CXXTemporaryObjectExpr': {
        if (callerUsr && !isSystemFile(loc.file)) {
          this.handleConstruct(node, callerUsr, loc);
        }
        break;
      }
      default:
        break;
    }

    for (const child of node.inner ?? []) {
      this.collectEdges(child, nextCaller);
    }
  }

  private handleCall(node: RawNode, callerUsr: string, loc: { file: string; line: number; col: number }): void {
    const calleeExpr = this.unwrap(node.inner?.[0]);
    if (!calleeExpr) {
      this.recordUnresolved(callerUsr, undefined, 'ambiguous-name', loc);
      return;
    }
    if (calleeExpr.kind === 'DeclRefExpr') {
      const ref = calleeExpr.referencedDecl;
      if (!ref) {
        this.recordUnresolved(callerUsr, calleeExpr.name, 'ambiguous-name', loc);
        return;
      }
      if (FUNCTION_KINDS.has(ref.kind) || ref.kind === 'FunctionDecl') {
        const usr = this.calleeUsr(ref, loc);
        if (usr) {
          this.pushEdge(callerUsr, usr, 'direct', loc);
          this.recordBindings(callerUsr, usr, loc, (node.inner ?? []).slice(1));
        } else {
          this.recordUnresolved(callerUsr, ref.name, 'ambiguous-name', loc);
        }
      } else {
        // 间接调用（函数指针变量/参数/字段）：AST 侧不产边，但显式记录为未解析点（C-01 不静默丢弃）
        this.recordUnresolved(callerUsr, ref.name ?? calleeExpr.name, this.classifyIndirect(ref, calleeExpr), loc);
      }
      return;
    }
    // 函数指针数组下标、结构体成员函数指针、取地址等复杂被调表达式
    this.recordUnresolved(callerUsr, calleeExpr.name, this.classifyIndirect(undefined, calleeExpr), loc);
  }

  /** AST 侧可判定的未解析原因 */
  private classifyIndirect(ref: RawNode | undefined, expr: RawNode | undefined): UnresolvedReason {
    if (expr?.kind === 'ArraySubscriptExpr') return 'array-of-fnptr';
    if (expr?.kind === 'MemberExpr') return 'ptr-field';
    if (ref) {
      if (ref.kind === 'FieldDecl') return 'ptr-field';
      const qt = ref.type?.qualType ?? '';
      if (qt.includes('...')) return 'vararg-fnptr';
      if (ref.kind === 'VarDecl' || ref.kind === 'ParmVarDecl') return 'ptr-field';
    }
    return 'ambiguous-name';
  }

  private handleMemberCall(node: RawNode, callerUsr: string, loc: { file: string; line: number; col: number }): void {
    const member = node.inner?.[0];
    if (!member) {
      this.recordUnresolved(callerUsr, undefined, 'ambiguous-name', loc);
      return;
    }
    if (member.kind !== 'MemberExpr') {
      this.recordUnresolved(callerUsr, member.name, this.classifyIndirect(undefined, member), loc);
      return;
    }
    const methodId = member.referencedMemberDecl;
    if (!methodId) {
      this.recordUnresolved(callerUsr, member.name, 'ptr-field', loc);
      return;
    }
    // referencedMemberDecl 是节点 id 字符串：id -> usr -> symbol
    const usr = this.idToKey.get(methodId);
    const methodSym = usr ? this.idToSym.get(usr) : undefined;
    if (!methodSym || !isFunctionSym(methodSym)) {
      // 成员函数指针（非成员函数）：C-01 记为 ptr-field
      this.recordUnresolved(callerUsr, member.name, 'ptr-field', loc);
      return;
    }
    const args = (node.inner ?? []).slice(1);
    if (methodSym.isVirtual && methodSym.parentUsr) {
      // CHA：静态目标 + 所有 override（候选目标集合即 C-04 的 pointsToSet）
      const targets = this.chaTargets(methodSym);
      for (const t of targets) {
        this.pushEdge(callerUsr, t, 'virtual-cha', loc, targets);
        this.recordBindings(callerUsr, t, loc, args);
      }
    } else {
      this.pushEdge(callerUsr, methodSym.usr, 'direct', loc);
      this.recordBindings(callerUsr, methodSym.usr, loc, args);
    }
  }

  private handleConstruct(node: RawNode, callerUsr: string, loc: { file: string; line: number; col: number }): void {
    // CXXConstructExpr 无 referencedDecl 字段：用 type.qualType 解析目标类，再按实参匹配构造函数
    const typeName = this.typeToClass(node.type?.qualType ?? node.type?.desugaredQualType ?? '');
    if (!typeName) return;
    const args = node.inner ?? [];
    const argTypes = args.map((a) => this.typeToParam(a.type?.qualType ?? a.type?.desugaredQualType ?? ''));
    const ctor = this.findConstructor(typeName, argTypes);
    if (ctor) {
      this.pushEdge(callerUsr, ctor, 'direct', loc);
      this.recordBindings(callerUsr, ctor, loc, args);
    } else {
      this.recordUnresolved(callerUsr, typeName, 'ambiguous-name', loc);
    }
  }

  /** 记录未解析调用点（C-01） */
  private recordUnresolved(
    callerUsr: string,
    calleeRaw: string | undefined,
    reason: UnresolvedReason,
    loc: { file: string; line: number; col: number },
  ): void {
    this.unresolvedCalls.push({
      siteFile: loc.file,
      siteLine: loc.line,
      siteCol: loc.col,
      callerUsr,
      calleeRaw,
      reason,
      tuFile: this.tuFile,
      confidence: 'none',
    });
  }

  /** 直接调用的目标形参表（按声明位置排序） */
  private calleeParams(calleeUsr: string): Symbol[] {
    const list: Symbol[] = [];
    for (const sym of this.idToSym.values()) {
      if (sym.kind === 'Parameter' && sym.parentUsr === calleeUsr) list.push(sym);
    }
    list.sort((a, b) => a.line - b.line || a.col - b.col);
    return list;
  }

  /** 记录调用点的实参↔形参绑定（C-02；直接调用） */
  private recordBindings(
    callerUsr: string,
    calleeUsr: string,
    loc: { file: string; line: number; col: number },
    args: RawNode[],
  ): void {
    const params = this.calleeParams(calleeUsr);
    const callee = this.idToSym.get(calleeUsr);
    const variadic = /\.\.\./.test(callee?.typeText ?? '');
    const callSite = { file: loc.file, line: loc.line, col: loc.col };
    for (let i = 0; i < args.length; i++) {
      const formal = params[i];
      const isDefault =
        args[i]?.kind === 'CXXDefaultArgExpr' || args[i]?.kind === 'CXXDefaultInitExpr';
      let mapping: ParamMapping = 'positional';
      if (isDefault) mapping = 'default';
      else if (!formal && variadic) mapping = 'vararg';
      this.paramBindings.push({
        callerUsr,
        calleeUsr,
        callSite,
        argIndex: i,
        argExpr: isDefault ? undefined : this.argText(loc.file, args[i]),
        formalUsr: formal?.usr,
        formalIndex: formal ? i : undefined,
        mapping,
      });
    }
    // 调用未提供的形参：C++ 默认参数（AST 已做缺省补全，这里记录可查询的默认映射）
    for (let i = args.length; i < params.length; i++) {
      if (args.length === 0) break;
      this.paramBindings.push({
        callerUsr,
        calleeUsr,
        callSite,
        argIndex: i,
        formalUsr: params[i].usr,
        formalIndex: i,
        mapping: 'default',
      });
    }
  }

  /** 实参源码文本（按 range 偏移截取，截断 120 字符） */
  private argText(file: string, arg: RawNode): string | undefined {
    const begin = arg.range?.begin?.offset;
    const end = arg.range?.end?.offset;
    // clang 的 range.end.offset 指向最后一个 token 的起点，需加上该 token 长度
    const tokLen = arg.range?.end?.tokLen ?? 0;
    const text = this.lines.slice(file, begin, end === undefined ? undefined : end + tokLen);
    if (text === undefined) return undefined;
    const trimmed = text.replace(/\s+/g, ' ').trim();
    return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
  }

  /** 去掉 class/struct/union 前缀、模板实参、指针引用与 cv 限定 */
  private typeToClass(qt: string): string {
    let s = qt;
    s = s.replace(/^(class|struct|union)\s+/, '');
    s = s.replace(/<[^<>]*>/, '');
    s = s.replace(/[*&]/g, '');
    s = s.replace(/const\s+|volatile\s+/g, '').trim();
    return s;
  }

  private typeToParam(qt: string): string {
    return qt.replace(/const\s+|volatile\s+/g, '').replace(/[*&]/g, '').replace(/\s+/g, ' ').trim();
  }

  private findConstructor(className: string, argTypes: string[]): string | undefined {
    const classUsr = this.resolveBase(className) ?? `cls:${className}`;
    const candidates: Symbol[] = [];
    for (const sym of this.idToSym.values()) {
      if (sym.kind === 'Constructor' && sym.parentUsr === classUsr) candidates.push(sym);
    }
    if (!candidates.length) return undefined;
    const want = argTypes.map((t) => this.typeToParam(t));
    for (const c of candidates) {
      const params = paramTypes(c.typeText ?? '');
      if (params.length === want.length && params.every((p, i) => this.typeToParam(p) === want[i])) return c.usr;
    }
    const arityMatch = candidates.find((c) => paramTypes(c.typeText ?? '').length === argTypes.length);
    return arityMatch?.usr ?? candidates[0]?.usr;
  }

  /** 解包 ImplicitCastExpr / CStyleCastExpr / ParenExpr / MaterializeTemporaryExpr */
  private unwrap(node: RawNode | undefined): RawNode | undefined {
    let n = node;
    while (n && ['ImplicitCastExpr', 'CStyleCastExpr', 'ParenExpr', 'MaterializeTemporaryExpr', 'CXXBindTemporaryExpr'].includes(n.kind)) {
      n = n.inner?.[0];
    }
    return n;
  }

  /** 通过 id 映射解析被调用者；miss 时按 name+type 兜底合成 */
  private calleeUsr(ref: RawNode, loc: { file: string; line: number; col: number }): string | undefined {
    if (ref.id) {
      const k = this.idToKey.get(ref.id);
      if (k) return k;
    }
    // 兜底：模板实例化等（referencedDecl 内联出现，未在 pass1 建映射）
    const name = ref.name ?? 'anonymous';
    const typeText = ref.type?.qualType ?? '';
    const qualified = name;
    const usr = ref.mangledName ?? `${name}|${typeText}`;
    if (!this.idToSym.has(usr)) {
      const sk: SymbolKind =
        ref.kind === 'CXXConstructorDecl' ? 'Constructor'
        : ref.kind === 'CXXDestructorDecl' ? 'Destructor'
        : ref.kind === 'CXXMethodDecl' ? 'Method'
        : 'Function';
      this.emit({
        usr,
        name,
        qualifiedName: qualified,
        kind: sk,
        file: loc.file,
        line: loc.line,
        col: loc.col,
        endLine: loc.line,
        endCol: loc.col,
        linkage: 'external',
        isDefinition: true,
        typeText,
      });
    }
    return usr;
  }

  private chaTargets(method: Symbol): string[] {
    const baseClass = method.parentUsr!;
    const targets = new Set<string>();
    const classSet = new Set<string>([baseClass, ...this.allDerived(baseClass)]);
    const sig = `${method.name}|${method.typeText ?? ''}`;
    for (const sym of this.idToSym.values()) {
      if (!isFunctionSym(sym) || !sym.parentUsr) continue;
      if (!classSet.has(sym.parentUsr)) continue;
      // 纯虚声明无函数体，不可能成为运行时目标，CHA 只保留具体 override
      if (sym.isVirtual && !sym.isPureVirtual && `${sym.name}|${sym.typeText ?? ''}` === sig) targets.add(sym.usr);
    }
    // 无具体实现时回退到静态目标（保底）
    if (!targets.size) targets.add(method.usr);
    return [...targets];
  }

  private allDerived(base: string): Set<string> {
    const seen = new Set<string>();
    const visit = (u: string) => {
      for (const e of this.inheritEdges) {
        if (e.baseUsr === u && !seen.has(e.derivedUsr)) {
          seen.add(e.derivedUsr);
          visit(e.derivedUsr);
        }
      }
    };
    visit(base);
    return seen;
  }

  // ====================================================================
  // 第三遍：过程内 def-use（C-03）
  // ====================================================================

  /** 遍历 AST，按函数体收集 def/use/字段/解引用/数组下标/实参/返回行 */
  private collectDataFlows(node: RawNode, callerUsr: string | null): void {
    if (node.loc) this.resolveLoc(node.loc);
    const loc = { file: this.currentFile, line: this.currentLine, col: node.loc?.col ?? 0 };

    let nextCaller: string | null = callerUsr;
    if (FUNCTION_KINDS.has(node.kind) && node.id) {
      const key = this.idToKey.get(node.id);
      if (key) nextCaller = key;
    }

    if (nextCaller && !isSystemFile(loc.file)) {
      this.classifyDataFlow(node, nextCaller, loc);
    }

    for (const child of node.inner ?? []) {
      this.collectDataFlows(child, nextCaller);
    }
  }

  // ====================================================================
  // C-06：全局操作表注册提示（socket ops / file_operations 等）
  // ====================================================================

  /** 扫描本 TU 文件级变量初始化器里的函数引用，作为入口点规则引擎的输入 */
  private collectEntryHints(node: RawNode, parentKind: string | null): void {
    if (node.loc) this.resolveLoc(node.loc);
    const kind = node.kind;
    if (
      kind === 'VarDecl' &&
      (parentKind === 'TranslationUnitDecl' || parentKind === 'NamespaceDecl' || parentKind === 'LinkageSpecDecl') &&
      node.inner !== undefined &&
      node.inner.length > 0 &&
      node.name
    ) {
      const loc = this.resolveLoc(node.loc);
      if (loc.file === this.tuFile) {
        const seen = new Set<string>();
        const tableName = node.name;
        for (const init of node.inner) {
          this.walkInitRefs(init, (ref) => {
            const refName = ref.referencedDecl?.name;
            if (!refName || seen.has(refName)) return;
            seen.add(refName);
            const refId = ref.referencedDecl?.id;
            this.entryHints.push({
              funcUsr: refId ? this.idToKey.get(refId) : undefined,
              funcName: refName,
              tableName,
              tableUsr: node.id ? this.idToKey.get(node.id) : undefined,
              file: loc.file,
              line: loc.line,
            });
          });
        }
      }
    }
    for (const child of node.inner ?? []) {
      this.collectEntryHints(child, kind);
    }
  }

  /** 收集初始化器子树里引用的函数声明 */
  private walkInitRefs(node: RawNode, cb: (ref: RawNode) => void): void {
    if (node.kind === 'DeclRefExpr' && node.referencedDecl && FUNCTION_KINDS.has(node.referencedDecl.kind)) {
      cb(node);
    }
    for (const child of node.inner ?? []) {
      this.walkInitRefs(child, cb);
    }
  }

  private classifyDataFlow(
    node: RawNode,
    funcUsr: string,
    loc: { file: string; line: number; col: number },
  ): void {
    switch (node.kind) {
      case 'BinaryOperator':
      case 'CompoundAssignOperator': {
        const op = String((node.opcode as string | undefined) ?? '');
        if (op.endsWith('=')) this.dfAssignment(node, op, funcUsr, loc);
        break;
      }
      case 'VarDecl': {
        // 函数内局部变量声明：def 行；初始化表达式由递归继续产生 use/read-field
        if (node.storageClass !== 'extern' && node.inner?.length) {
          this.dfRow(funcUsr, 'def', this.declUsr(node), node.name, loc, 'decl-init');
        }
        break;
      }
      case 'ParmDecl': {
        this.dfRow(funcUsr, 'def', this.declUsr(node), node.name, loc, 'param');
        break;
      }
      case 'ReturnStmt': {
        for (const child of node.inner ?? []) {
          for (const ref of this.declRefsOf(child)) {
            this.dfRow(funcUsr, 'return', this.declUsr(ref), ref.name, loc, 'return');
          }
        }
        break;
      }
      case 'UnaryOperator': {
        const op = String((node.opcode as string | undefined) ?? '');
        if (op === '*') {
          const operand = this.unwrap(node.inner?.[0]);
          const ref = operand?.kind === 'DeclRefExpr' ? operand : undefined;
          this.dfRow(
            funcUsr,
            'deref',
            ref?.referencedDecl ? this.declUsr(ref.referencedDecl) : undefined,
            ref?.name,
            loc,
            'expr',
            this.dfBaseText(node),
            this.dfText(node),
          );
        }
        break;
      }
      case 'ArraySubscriptExpr': {
        this.dfRow(
          funcUsr,
          'array-index',
          this.dfBaseUsr(node),
          this.dfBaseName(node),
          loc,
          'expr',
          this.dfBaseText(node),
          this.dfText(node),
        );
        break;
      }
      case 'MemberExpr': {
        if (this.dfExcluded.has(node.id ?? '')) break;
        this.dfRow(
          funcUsr,
          'read-field',
          this.dfBaseUsr(node),
          this.dfBaseName(node),
          loc,
          'expr',
          this.dfBaseText(node),
          this.dfText(node),
        );
        break;
      }
      case 'CallExpr':
      case 'CXXMemberCallExpr':
      case 'CXXOperatorCallExpr': {
        for (const arg of (node.inner ?? []).slice(1)) {
          const unwrapped = this.unwrap(arg);
          if (unwrapped?.kind === 'DeclRefExpr') {
            this.dfRow(funcUsr, 'call-arg', this.declUsr(unwrapped.referencedDecl), unwrapped.name, loc, 'call');
            if (arg.id) this.dfExcluded.add(arg.id);
          }
        }
        break;
      }
      case 'DeclRefExpr': {
        if (this.dfExcluded.has(node.id ?? '')) break;
        const ref = node.referencedDecl;
        if (!ref) break;
        if (['Variable', 'Field', 'Parameter', 'LocalVariable'].includes(this.declKind(ref))) {
          this.dfRow(funcUsr, 'use', this.declUsr(ref), ref.name ?? node.name, loc, 'expr');
        }
        break;
      }
      default:
        break;
    }
  }

  /** 赋值语句：LHS 产 def/write-field/array-index；RHS 递归产生 use/read-field */
  private dfAssignment(
    node: RawNode,
    op: string,
    funcUsr: string,
    loc: { file: string; line: number; col: number },
  ): void {
    const stmtKind = op === '=' ? 'assign' : 'compound-assign';
    const lhs = node.inner?.[0];
    if (!lhs) return;
    if (lhs.kind === 'DeclRefExpr') {
      this.dfRow(funcUsr, 'def', this.declUsr(lhs.referencedDecl), lhs.name, loc, stmtKind);
      if (lhs.id) this.dfExcluded.add(lhs.id);
    } else if (lhs.kind === 'MemberExpr') {
      this.dfRow(
        funcUsr,
        'write-field',
        this.dfBaseUsr(lhs),
        this.dfBaseName(lhs),
        loc,
        stmtKind,
        this.dfBaseText(lhs),
        this.dfText(lhs),
      );
      this.excludeSubtree(lhs);
    } else if (lhs.kind === 'ArraySubscriptExpr') {
      this.dfRow(
        funcUsr,
        'array-index',
        this.dfBaseUsr(lhs),
        this.dfBaseName(lhs),
        loc,
        stmtKind,
        this.dfBaseText(lhs),
        this.dfText(lhs),
      );
      this.excludeSubtree(lhs);
    } else {
      this.excludeSubtree(lhs);
    }
  }

  /** 把子树标记为「写入侧」，避免同一声明被重复计为 use/read-field */
  private excludeSubtree(node: RawNode): void {
    if (node.id) this.dfExcluded.add(node.id);
    for (const child of node.inner ?? []) this.excludeSubtree(child);
  }

  private declKind(ref: RawNode): string {
    const sym = ref.id ? this.idToSym.get(this.idToKey.get(ref.id) ?? '') : undefined;
    if (sym) {
      if (sym.kind === 'LocalVariable') return 'LocalVariable';
      return 'Variable';
    }
    return ref.kind === 'ParmDecl'
      ? 'Parameter'
      : ref.kind === 'FieldDecl'
        ? 'Field'
        : ref.kind === 'VarDecl'
          ? 'Variable'
          : 'other';
  }

  private declUsr(ref: RawNode | undefined): string | undefined {
    if (!ref?.id) return undefined;
    return this.idToKey.get(ref.id);
  }

  /** 从表达式（可含 cast/paren）取出所有直接 DeclRefExpr */
  private declRefsOf(node: RawNode): RawNode[] {
    const out: RawNode[] = [];
    const visit = (n: RawNode | undefined) => {
      const u = this.unwrap(n);
      if (!u) return;
      if (u.kind === 'DeclRefExpr') {
        out.push(u);
        return;
      }
      for (const c of u.inner ?? []) visit(c);
    };
    visit(node);
    return out;
  }

  private dfBaseUsr(node: RawNode): string | undefined {
    const base = this.unwrap(node.inner?.[0]);
    return base?.kind === 'DeclRefExpr' ? this.declUsr(base.referencedDecl) : undefined;
  }

  private dfBaseName(node: RawNode): string | undefined {
    const base = this.unwrap(node.inner?.[0]);
    return base?.kind === 'DeclRefExpr' ? base.name : undefined;
  }

  /** 基表达式源码文本（p、items[i] 等） */
  private dfBaseText(node: RawNode): string | undefined {
    const base = node.inner?.[0];
    return base ? this.dfText(base) : undefined;
  }

  /** 节点 range 的源码文本（去掉首尾空白，截断 120 字符） */
  private dfText(node: RawNode): string | undefined {
    const file = node.range?.begin?.file ?? this.currentFile;
    const begin = node.range?.begin?.offset;
    const end = node.range?.end?.offset;
    if (begin === undefined || end === undefined) return undefined;
    const text = this.lines.slice(file, begin, end + (node.range?.end?.tokLen ?? 0));
    const trimmed = text?.replace(/\s+/g, ' ').trim();
    return trimmed ? (trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed) : undefined;
  }

  private dfRow(
    funcUsr: string,
    kind: DataFlowKind,
    varUsr: string | undefined,
    varName: string | undefined,
    loc: { file: string; line: number; col: number },
    stmtKind?: string,
    baseVar?: string,
    fieldText?: string,
  ): void {
    if (!loc.file || loc.line <= 0) return;
    if (!varUsr && !varName && !fieldText) return;
    const key = [funcUsr, kind, varUsr ?? varName ?? '', fieldText ?? '', loc.file, loc.line, loc.col].join('|');
    if (this.dfSeen.has(key)) return;
    this.dfSeen.add(key);
    this.dataFlows.push({
      funcUsr,
      varUsr,
      varName,
      kind,
      file: loc.file,
      line: loc.line,
      col: loc.col,
      ...(stmtKind ? { stmtKind } : {}),
      ...(baseVar ? { baseVar } : {}),
      ...(fieldText ? { fieldText } : {}),
    });
  }

  private pushEdge(
    callerUsr: string,
    calleeUsr: string,
    kind: CallEdge['kind'],
    loc: { file: string; line: number; col: number },
    pointsToSet?: string[],
  ): void {
    if (!calleeUsr || !callerUsr) return;
    this.callEdges.push({
      callerUsr,
      calleeUsr,
      kind,
      callSite: { file: loc.file, line: loc.line, col: loc.col },
      confidence: kind === 'direct' ? 'high' : kind === 'virtual-cha' ? 'medium' : 'low',
      ...(pointsToSet ? { pointsToSet } : {}),
    });
  }
}

function isFunctionSym(s: Symbol): boolean {
  return ['Function', 'Method', 'Constructor', 'Destructor'].includes(s.kind);
}

/** 从函数 qualType（如 "void (double)"）提取参数类型列表 */
function paramTypes(qt: string): string[] {
  const m = /\(([^)]*)\)\s*(?:const)?\s*$/.exec(qt);
  if (!m || !m[1].trim()) return [];
  return m[1].split(',').map((s) => s.trim());
}

/** 解析 clang AST JSON 输出 */
export function parseAstJson(stdout: string, file: string): PartialIndex {
  const root = JSON.parse(stdout) as RawNode;
  return new Parser(file).parse(root);
}
