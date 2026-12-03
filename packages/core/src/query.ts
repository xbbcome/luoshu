import type { CallEdge, EdgeKind, QueryOptions, Symbol } from './types.js';
import { CallGraph } from './graph.js';

export interface CalleeResult {
  callee: Symbol;
  edges: CallEdge[];
  byKind: Record<EdgeKind, number>;
}

export interface CallerResult {
  caller: Symbol;
  edges: CallEdge[];
  byKind: Record<EdgeKind, number>;
}

/** 一条调用路径（含每步的边类型与调用点） */
export interface CallPath {
  nodes: Symbol[];
  edges: CallEdge[];
  kinds: EdgeKind[];
}

const ALL_KINDS: EdgeKind[] = ['direct', 'virtual-cha', 'indirect-svf'];

function filterKinds(o?: QueryOptions): EdgeKind[] {
  return o?.edgeKinds && o.edgeKinds.length ? o.edgeKinds : ALL_KINDS;
}

function isSystemFile(f: string): boolean {
  return /(^|\/)(usr\/include|usr\/lib|include\/c\+\+|include\/x86_64)/.test(f);
}

/** 项目外符号（系统头/内核/第三方库中被调用的函数，为消除悬空边而合成） */
function isExternal(s: Symbol): boolean {
  return s.isExternal === true;
}

/**
 * 是否对默认查询可见：
 * - includeSystem=true 时全部可见（含外部/系统符号）；
 * - 否则隐藏外部符号与位于系统路径的符号。
 */
function visible(s: Symbol, opts?: QueryOptions): boolean {
  if (opts?.includeSystem) return true;
  return !isExternal(s) && !isSystemFile(s.file);
}

/**
 * 「同一 TU」近似判定：调用方与被调方声明/定义在同一文件。
 * （抽取器不记录每个符号所属的翻译单元，故以文件相同近似；
 * 对 static/内部链接函数与同文件内的调用是精确的。）
 */
function sameTu(a: Symbol, b: Symbol, opts?: QueryOptions): boolean {
  if (opts?.crossTu !== false) return true;
  return a.file === b.file;
}

/**
 * 调用链查询引擎。
 * 所有查询均支持按边类型（direct/virtual-cha/indirect-svf）过滤，
 * 支持是否跨 TU、是否包含系统/外部符号。
 */
export class QueryEngine {
  constructor(private readonly g: CallGraph) {}

  /** f 直接调用了谁（含边来源统计）；默认隐藏外部/系统被调者 */
  callees(fUsr: string, opts?: QueryOptions): CalleeResult[] {
    const kinds = filterKinds(opts);
    const caller = this.g.symbol(fUsr);
    const edges = this.g.edgesFrom(fUsr, kinds);
    const grouped = new Map<string, CallEdge[]>();
    for (const e of edges) {
      const callee = this.g.symbol(e.calleeUsr);
      if (!callee || !visible(callee, opts)) continue;
      if (caller && !sameTu(caller, callee, opts)) continue;
      push(grouped, e.calleeUsr, e);
    }
    return [...grouped.entries()].map(([usr, es]) => {
      const byKind = { direct: 0, 'virtual-cha': 0, 'indirect-svf': 0 };
      for (const e of es) byKind[e.kind]++;
      return { callee: this.g.symbol(usr)!, edges: es, byKind };
    });
  }

  /** 谁调用了 f（反向，含边来源统计）；默认隐藏外部/系统调用方 */
  callers(fUsr: string, opts?: QueryOptions): CallerResult[] {
    const kinds = filterKinds(opts);
    const callee = this.g.symbol(fUsr);
    const edges = this.g.edgesTo(fUsr, kinds);
    const grouped = new Map<string, CallEdge[]>();
    for (const e of edges) {
      const caller = this.g.symbol(e.callerUsr);
      if (!caller || !visible(caller, opts)) continue;
      if (callee && !sameTu(caller, callee, opts)) continue;
      push(grouped, e.callerUsr, e);
    }
    return [...grouped.entries()].map(([usr, es]) => {
      const byKind = { direct: 0, 'virtual-cha': 0, 'indirect-svf': 0 };
      for (const e of es) byKind[e.kind]++;
      return { caller: this.g.symbol(usr)!, edges: es, byKind };
    });
  }

  /** 被默认隐藏的外部/系统被调者数量（distinct），用于 CLI 提示 */
  hiddenExternalCallees(fUsr: string, opts?: QueryOptions): number {
    if (opts?.includeSystem) return 0;
    const seen = new Set<string>();
    for (const e of this.g.edgesFrom(fUsr, filterKinds(opts))) {
      const c = this.g.symbol(e.calleeUsr);
      if (c && !visible(c, opts)) seen.add(e.calleeUsr);
    }
    return seen.size;
  }

  /** 被默认隐藏的外部/系统调用方数量（distinct），用于 CLI 提示 */
  hiddenExternalCallers(fUsr: string, opts?: QueryOptions): number {
    if (opts?.includeSystem) return 0;
    const seen = new Set<string>();
    for (const e of this.g.edgesTo(fUsr, filterKinds(opts))) {
      const c = this.g.symbol(e.callerUsr);
      if (c && !visible(c, opts)) seen.add(e.callerUsr);
    }
    return seen.size;
  }

  /** 从 from 到 to 的全部调用路径（BFS 逐层扩展 + 路径去环） */
  chain(fromUsr: string, toUsr: string, opts?: QueryOptions): CallPath[] {
    const kinds = filterKinds(opts);
    const maxDepth = opts?.maxDepth ?? 16;
    const limit = opts?.limit ?? 100;
    const from = this.g.symbol(fromUsr);
    const to = this.g.symbol(toUsr);
    if (!from || !to) return [];
    if (fromUsr === toUsr) return [{ nodes: [from], edges: [], kinds: [] }];

    const results: CallPath[] = [];
    // BFS 队列：当前路径
    const queue: CallPath[] = [{ nodes: [from], edges: [], kinds: [] }];

    while (queue.length && results.length < limit) {
      const path = queue.shift()!;
      const last = path.nodes[path.nodes.length - 1].usr;
      const depth = path.edges.length;
      if (depth >= maxDepth) continue;

      const out = this.g.edgesFrom(last, kinds);
      for (const e of out) {
        const nextSym = this.g.symbol(e.calleeUsr);
        if (!nextSym || !visible(nextSym, opts)) continue;
        const callerSym = path.nodes[path.nodes.length - 1];
        if (!sameTu(callerSym, nextSym, opts)) continue;
        if (e.calleeUsr === toUsr) {
          results.push({
            nodes: [...path.nodes, to],
            edges: [...path.edges, e],
            kinds: [...path.kinds, e.kind],
          });
          if (results.length >= limit) break;
          continue;
        }
        // 避免在单条路径内成环
        if (path.nodes.some((n) => n.usr === e.calleeUsr)) continue;
        queue.push({
          nodes: [...path.nodes, nextSym],
          edges: [...path.edges, e],
          kinds: [...path.kinds, e.kind],
        });
      }
    }
    return results;
  }

  /** f 的可达子图（正向 BFS），返回可达函数集合 */
  reachable(fromUsr: string, opts?: QueryOptions): { functions: Symbol[]; edges: CallEdge[] } {
    const kinds = filterKinds(opts);
    const maxDepth = opts?.maxDepth ?? 64;
    const root = this.g.symbol(fromUsr);
    const seen = new Set<string>([fromUsr]);
    const edges: CallEdge[] = [];
    const queue: Array<{ sym: Symbol; depth: number }> = root
      ? [{ sym: root, depth: 0 }]
      : [];
    while (queue.length) {
      const { sym, depth } = queue.shift()!;
      if (depth >= maxDepth) continue;
      for (const e of this.g.edgesFrom(sym.usr, kinds)) {
        const next = this.g.symbol(e.calleeUsr);
        if (!next || !visible(next, opts)) continue;
        if (!sameTu(sym, next, opts)) continue;
        edges.push(e);
        if (!seen.has(e.calleeUsr)) {
          seen.add(e.calleeUsr);
          queue.push({ sym: next, depth: depth + 1 });
        }
      }
    }
    const functions = [...seen]
      .map((u) => this.g.symbol(u))
      .filter((s): s is Symbol => !!s);
    return { functions, edges };
  }
}

function push<K>(map: Map<K, CallEdge[]>, key: K, val: CallEdge) {
  let arr = map.get(key);
  if (!arr) map.set(key, (arr = []));
  arr.push(val);
}
