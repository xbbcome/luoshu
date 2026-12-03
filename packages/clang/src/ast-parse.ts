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
import type { CallEdge, InheritEdge, Linkage, Symbol, SymbolKind } from '@luoshu/core';

export interface PartialIndex {
  symbols: Symbol[];
  callEdges: CallEdge[];
  inheritEdges: InheritEdge[];
}

interface RawLoc {
  offset?: number;
  file?: string;
  line?: number;
  col?: number;
  tokLen?: number;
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

/** 按字节偏移算行列（读文件建行索引） */
class LineIndex {
  private cache = new Map<string, number[] | null>();
  /** 返回各行起始字节偏移（第 i 项 = 第 i+1 行起始偏移） */
  private indexOf(file: string): number[] | null {
    if (this.cache.has(file)) return this.cache.get(file)!;
    let starts: number[] | null = null;
    try {
      const text = readFileSync(file, 'utf8');
      starts = [0];
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) starts.push(i + 1);
      }
    } catch {
      starts = null;
    }
    this.cache.set(file, starts);
    return starts;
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
}

class Parser {
  private tuFile: string;
  private currentFile: string;
  private currentLine = 1;
  private nsStack: string[] = [];
  private classStack: ClassInfo[] = [];
  private inAnonNs = 0;
  private symbols: Symbol[] = [];
  private callEdges: CallEdge[] = [];
  private inheritEdges: InheritEdge[] = [];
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
    // 重置位置跟踪，第二遍独立扫描（loc 是增量编码）
    this.currentFile = this.tuFile;
    this.currentLine = 1;
    this.collectEdges(root, null);
    return { symbols: this.symbols, callEdges: this.callEdges, inheritEdges: this.inheritEdges };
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

  /** 生成稳定 USR */
  private keyFor(node: RawNode, kind: SymbolKind, qualifiedName: string, file: string): string {
    const internal = this.isInternal(node.storageClass);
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
          this.addSymbol(node, 'Namespace', loc);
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
            const key = this.addSymbol(node, sk, loc);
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
          const parent = this.classStack.length ? this.classStack[this.classStack.length - 1].key : undefined;
          const key = this.addSymbol(node, sk, loc, {
            parentUsr: parent,
            isVirtual: this.isVirtualMethod(node),
            isPureVirtual: node.pure === true,
            isStaticMethod: node.storageClass === 'static',
            signature: `${node.name ?? ''}${node.type?.qualType ?? ''}`,
          });
          childParentUsr = key;
        }
        break;
      }
      case 'VarDecl': {
        // 仅文件作用域变量（类成员是 FieldDecl，局部变量暂不索引）
        const atFileScope = this.classStack.length === 0 && parentUsr === null;
        if (!inSystem && atFileScope && !this.isInFunction()) {
          this.addSymbol(node, 'Variable', loc, { isConst: node.storageClass === 'const' });
        }
        break;
      }
      case 'FieldDecl': {
        const parent = this.classStack.length ? this.classStack[this.classStack.length - 1].key : undefined;
        if (!inSystem && parent) {
          const qname = `${parent}::${node.name ?? ''}`;
          this.addSymbol(node, 'Field', loc, {
            usr: qname,
            parentUsr: parent,
            isConst: !!node.storageClass,
          });
        }
        break;
      }
      case 'ParmVarDecl': {
        if (!inSystem && parentUsr) {
          const qname = `${parentUsr}#${node.name ?? ''}`;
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
      }
      default:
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

  private isInFunction(): boolean {
    // 在 collectSymbols 中，函数作用域通过 parentUsr 传递判断（文件作用域时 parentUsr === null）
    return false;
  }

  /** 方法是否虚：显式 virtual、pure，或带 override/final 属性（clang 对 override 不输出 virtual:true） */
  private isVirtualMethod(node: RawNode): boolean {
    if (node.virtual === true || node.pure === true) return true;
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
      case 'CXXConstructExpr': {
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
    if (!calleeExpr) return;
    if (calleeExpr.kind === 'DeclRefExpr') {
      const ref = calleeExpr.referencedDecl;
      if (!ref) return;
      if (FUNCTION_KINDS.has(ref.kind) || ref.kind === 'FunctionDecl') {
        const usr = this.calleeUsr(ref, loc);
        if (usr) this.pushEdge(callerUsr, usr, 'direct', loc);
      }
      // 否则为间接调用（函数指针），留给 SVF 解析，此处不产边
    }
  }

  private handleMemberCall(node: RawNode, callerUsr: string, loc: { file: string; line: number; col: number }): void {
    const member = node.inner?.[0];
    if (!member || member.kind !== 'MemberExpr') return;
    const methodId = member.referencedMemberDecl;
    if (!methodId) return;
    // referencedMemberDecl 是节点 id 字符串：id -> usr -> symbol
    const usr = this.idToKey.get(methodId);
    const methodSym = usr ? this.idToSym.get(usr) : undefined;
    if (!methodSym) return;
    if (methodSym.isVirtual && methodSym.parentUsr) {
      // CHA：静态目标 + 所有 override
      const targets = this.chaTargets(methodSym);
      for (const t of targets) this.pushEdge(callerUsr, t, 'virtual-cha', loc);
    } else {
      this.pushEdge(callerUsr, methodSym.usr, 'direct', loc);
    }
  }

  private handleConstruct(node: RawNode, callerUsr: string, loc: { file: string; line: number; col: number }): void {
    // CXXConstructExpr 无 referencedDecl 字段：用 type.qualType 解析目标类，再按实参匹配构造函数
    const typeName = this.typeToClass(node.type?.qualType ?? node.type?.desugaredQualType ?? '');
    if (!typeName) return;
    const argTypes = (node.inner ?? []).map((a) => this.typeToParam(a.type?.qualType ?? a.type?.desugaredQualType ?? ''));
    const ctor = this.findConstructor(typeName, argTypes);
    if (ctor) this.pushEdge(callerUsr, ctor, 'direct', loc);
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

  private pushEdge(callerUsr: string, calleeUsr: string, kind: CallEdge['kind'], loc: { file: string; line: number; col: number }): void {
    if (!calleeUsr || !callerUsr) return;
    this.callEdges.push({
      callerUsr,
      calleeUsr,
      kind,
      callSite: { file: loc.file, line: loc.line, col: loc.col },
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
