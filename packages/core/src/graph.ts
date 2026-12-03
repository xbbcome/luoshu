import type { CallEdge, CodeGraph, EdgeKind, InheritEdge, Symbol } from './types.js';

/** 判断符号是否为"可被调用"的函数类符号 */
export function isFunctionSymbol(s: Symbol): boolean {
  return (
    s.kind === 'Function' ||
    s.kind === 'Method' ||
    s.kind === 'Constructor' ||
    s.kind === 'Destructor'
  );
}

/**
 * 索引化的代码图谱：在 CodeGraph 之上构建邻接表/反向边/类层次，
 * 供查询引擎高效使用。
 */
export class CallGraph {
  readonly symbols: Map<string, Symbol>;
  /** caller -> 出边（按 kind 分组） */
  readonly outEdges: Map<string, CallEdge[]>;
  /** callee -> 入边 */
  readonly inEdges: Map<string, CallEdge[]>;
  /** derived -> 直接基类列表 */
  readonly bases: Map<string, InheritEdge[]>;
  /** base -> 直接派生类列表 */
  readonly derived: Map<string, InheritEdge[]>;
  /** 名字 -> 符号（用于模糊查找） */
  readonly byName: Map<string, Symbol[]>;
  /** 函数类符号 USR 集合 */
  readonly functionUsrs: Set<string>;

  constructor(public readonly raw: CodeGraph) {
    this.symbols = new Map(Object.entries(raw.symbols));
    this.outEdges = new Map();
    this.inEdges = new Map();
    this.bases = new Map();
    this.derived = new Map();
    this.byName = new Map();
    this.functionUsrs = new Set();

    for (const [usr, sym] of this.symbols) {
      if (isFunctionSymbol(sym)) this.functionUsrs.add(usr);
      let arr = this.byName.get(sym.name);
      if (!arr) this.byName.set(sym.name, (arr = []));
      arr.push(sym);
    }

    for (const e of raw.callEdges) {
      push(this.outEdges, e.callerUsr, e);
      push(this.inEdges, e.calleeUsr, e);
    }

    for (const ih of raw.inheritEdges) {
      push(this.bases, ih.derivedUsr, ih);
      push(this.derived, ih.baseUsr, ih);
    }
  }

  /** 按 usr 取符号 */
  symbol(usr: string): Symbol | undefined {
    return this.symbols.get(usr);
  }

  /** 按名字取符号（可限定 kind） */
  findByName(name: string): Symbol[] {
    return this.byName.get(name) ?? [];
  }

  /** 取函数符号（usr 可能来自名字解析） */
  resolveFunction(usrOrName: string): Symbol[] {
    const direct = this.symbols.get(usrOrName);
    if (direct && isFunctionSymbol(direct)) return [direct];
    // 全限定名 / 名字匹配
    const hits: Symbol[] = [];
    for (const sym of this.symbols.values()) {
      if (!isFunctionSymbol(sym)) continue;
      if (sym.usr === usrOrName || sym.name === usrOrName || sym.qualifiedName === usrOrName) {
        hits.push(sym);
      }
    }
    return hits;
  }

  /** 取全部函数符号 */
  allFunctions(): Symbol[] {
    return [...this.symbols.values()].filter(isFunctionSymbol);
  }

  /** 出边（按 kind 过滤） */
  edgesFrom(usr: string, kinds?: EdgeKind[]): CallEdge[] {
    const es = this.outEdges.get(usr) ?? [];
    return kinds ? es.filter((e) => kinds.includes(e.kind)) : es;
  }

  /** 入边 */
  edgesTo(usr: string, kinds?: EdgeKind[]): CallEdge[] {
    const es = this.inEdges.get(usr) ?? [];
    return kinds ? es.filter((e) => kinds.includes(e.kind)) : es;
  }

  /** 直接基类 USR 集合 */
  directBases(usr: string): string[] {
    return (this.bases.get(usr) ?? []).map((e) => e.baseUsr);
  }

  /** 全部基类（传递闭包） */
  allBases(usr: string): Set<string> {
    const seen = new Set<string>();
    const visit = (u: string) => {
      for (const b of this.directBases(u)) {
        if (!seen.has(b)) {
          seen.add(b);
          visit(b);
        }
      }
    };
    visit(usr);
    return seen;
  }

  /** 全部派生类（传递闭包） */
  allDerived(usr: string): Set<string> {
    const seen = new Set<string>();
    const visit = (u: string) => {
      for (const d of (this.derived.get(u) ?? []).map((e) => e.derivedUsr)) {
        if (!seen.has(d)) {
          seen.add(d);
          visit(d);
        }
      }
    };
    visit(usr);
    return seen;
  }

  /** 类层次：求某虚函数的所有 override 目标（用于 CHA） */
  chaTargets(virtualMethodUsr: string): string[] {
    const method = this.symbols.get(virtualMethodUsr);
    if (!method?.parentUsr) return [virtualMethodUsr];
    const baseClass = method.parentUsr;
    const targets = new Set<string>();
    // 该基类及其所有派生类里，与该方法同签名（同 qualifiedName 尾部）的 override
    const classSet = new Set<string>([baseClass, ...this.allDerived(baseClass)]);
    const methodSig = signatureKey(method);
    for (const sym of this.symbols.values()) {
      if (!isFunctionSymbol(sym) || !sym.parentUsr) continue;
      if (!classSet.has(sym.parentUsr)) continue;
      if (signatureKey(sym) === methodSig && sym.isVirtual) targets.add(sym.usr);
    }
    return targets.size ? [...targets] : [virtualMethodUsr];
  }
}

function signatureKey(s: Symbol): string {
  // 类内方法：用名字 + 参数类型文本近似签名（USR 已含类型，故同 USR 前缀者天然同签名）
  return s.name + '|' + (s.typeText ?? '');
}

function push<K>(map: Map<K, CallEdge[] | InheritEdge[]>, key: K, val: CallEdge | InheritEdge) {
  let arr = map.get(key) as (CallEdge | InheritEdge)[] | undefined;
  if (!arr) map.set(key, (arr = []));
  arr.push(val);
}
