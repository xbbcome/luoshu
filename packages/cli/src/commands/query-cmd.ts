import type { DataFlow, EdgeKind, EntryKind, QueryOptions, Symbol } from '@luoshu/core';
import { isFunctionSymbol, QueryEngine } from '@luoshu/core';
import { loadGraph } from './load.js';
import { parseFlags, parseProjectArg } from '../main.js';
import {
  SCHEMA_VERSION,
  type OutputMode,
  edgeJson,
  errorPayload,
  symbolJson,
  writeJson,
  writeNdjson,
} from './json-format.js';

const EDGE_KINDS: EdgeKind[] = ['direct', 'virtual-cha', 'indirect-svf'];
/** 不带值的布尔 flag（位置参数解析时不能吞掉它们后面的参数） */
const BOOL_FLAGS = new Set(['--system', '--same-tu', '--json', '--ndjson', '--entries']);

/** C-06 入口点类别（与 core EntryKind 对齐） */
const ENTRY_KINDS: EntryKind[] = [
  'process',
  'syscall',
  'ioctl',
  'netlink',
  'lib-api',
  'exported-symbol',
  'test',
  'user-defined',
];

/** 参数错误：退出码 2（区别于运行时错误 1） */
class UsageError extends Error {}

export async function runQuery(cmd: string, args: string[]): Promise<number> {
  const { projectRoot, rest } = parseProjectArg(args);
  let mode: OutputMode | null = null;
  try {
    const flags = parseFlags(rest);
    const wantsJson = flags.has('json');
    const wantsNdjson = flags.has('ndjson');
    mode = wantsJson ? 'json' : wantsNdjson ? 'ndjson' : null;
    if (wantsJson && wantsNdjson) throw new UsageError('--json 与 --ndjson 不能同时使用');
    const positional = positionalArgs(rest);
    const g = loadGraph(projectRoot);
    const q = new QueryEngine(g);

    switch (cmd) {
      case 'stats': {
        const view = collectStats(g);
        return mode ? emitStats(mode, projectRoot, view) : printStats(view);
      }
      case 'symbols': {
        const view = collectSymbols(g, flags);
        return mode ? emitSymbols(mode, projectRoot, view) : printSymbols(view);
      }
      case 'callees': {
        const opts = parseQueryOptions(flags);
        const f = requireOneFunction(g, positional[0], cmd);
        const r = q.callees(f.usr, opts);
        const hidden = q.hiddenExternalCallees(f.usr, opts);
        return mode
          ? emitCallees(mode, projectRoot, f, r, hidden, opts)
          : printCallees(r, hidden);
      }
      case 'callers': {
        const opts = parseQueryOptions(flags);
        const f = requireOneFunction(g, positional[0], cmd);
        const r = q.callers(f.usr, opts);
        const hidden = q.hiddenExternalCallers(f.usr, opts);
        return mode
          ? emitCallers(mode, projectRoot, f, r, hidden, opts)
          : printCallers(r, hidden);
      }
      case 'chain': {
        const opts = parseQueryOptions(flags);
        const from = requireOneFunction(g, positional[0], 'chain');
        const to = requireOneFunction(g, positional[1], 'chain');
        const paths = q.chain(from.usr, to.usr, opts);
        return mode
          ? emitChain(mode, projectRoot, from, to, paths, opts)
          : printChain(paths, from, to);
      }
      case 'reach': {
        const opts = parseQueryOptions(flags);
        if (flags.has('entries')) {
          const r = q.reachableFromEntries(opts);
          return mode
            ? emitReachEntries(mode, projectRoot, r, opts)
            : printReachEntries(r.entries.length, r.functions.length, r.edges.length);
        }
        const f = requireOneFunction(g, positional[0], 'reach');
        const r = q.reachable(f.usr, opts);
        return mode
          ? emitReach(mode, projectRoot, f, r, opts)
          : printReach(f, r.functions.length, r.edges.length);
      }
      case 'flow': {
        const target = positional[0];
        if (!target) {
          throw new UsageError('flow 需要一个函数名/全限定名/USR，或一个变量名参数');
        }
        const varFilter = flags.get('var')?.[0];
        const fns = g.resolveFunction(target);
        if (fns.length > 1) {
          const names = fns.map((h) => `  ${h.qualifiedName} [${h.file}:${h.line}]`);
          throw new UsageError(`函数名有歧义，请用全限定名或 USR:\n${names.join('\n')}`);
        }
        if (fns.length === 1) {
          const rows = q.dataFlows(fns[0].usr, varFilter ? [varFilter] : undefined);
          return mode
            ? emitFlow(mode, projectRoot, fns[0], rows, varFilter)
            : printFlow(fns[0], rows);
        }
        // 不是函数：按变量名跨函数查找
        const rows = (g.raw.dataFlows ?? []).filter(
          (r) => r.varName === target || r.varUsr === target,
        );
        if (!rows.length) {
          throw new UsageError(`未找到函数或变量: ${target}`);
        }
        return mode ? emitFlow(mode, projectRoot, null, rows, target) : printFlow(null, rows);
      }
      case 'entries': {
        const kinds = parseEntryKinds(flags);
        const rows = q.entries(kinds);
        return mode ? emitEntries(mode, projectRoot, rows, kinds) : printEntries(rows);
      }
      default:
        throw new UsageError(`未知命令: ${cmd}`);
    }
  } catch (e) {
    return reportError(cmd, mode, e);
  }
}

/** 解析位置参数（跳过 flags 及其值） */
function positionalArgs(rest: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      if (!BOOL_FLAGS.has(a)) i++; // 跳过 flag 的值
      continue;
    }
    positional.push(a);
  }
  return positional;
}

function parseIntFlag(
  flags: Map<string, string[]>,
  key: string,
  fallback: number,
  flagLabel: string,
  min = 0,
): number {
  const raw = flags.get(key)?.[0];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--${flagLabel} 需要一个${min > 0 ? '正' : '非负'}整数，收到: ${raw}`);
  }
  const n = Number(raw);
  if (n < min) throw new UsageError(`--${flagLabel} 不能小于 ${min}，收到: ${raw}`);
  return n;
}

function parseQueryOptions(flags: Map<string, string[]>): QueryOptions {
  const opts: QueryOptions = {};
  const rawKinds = flags.get('kinds')?.[0];
  if (rawKinds !== undefined) {
    const kinds = rawKinds
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    const bad = kinds.filter((k) => !EDGE_KINDS.includes(k as EdgeKind));
    if (bad.length) {
      throw new UsageError(
        `未知的边类型: ${bad.join(', ')}（可选 ${EDGE_KINDS.join(' / ')}）`,
      );
    }
    opts.edgeKinds = kinds as EdgeKind[];
  }
  if (flags.has('system')) opts.includeSystem = true;
  if (flags.has('same-tu')) opts.crossTu = false;
  if (flags.has('max-depth')) opts.maxDepth = parseIntFlag(flags, 'max-depth', 0, 'max-depth', 1);
  if (flags.has('limit')) opts.limit = parseIntFlag(flags, 'limit', 0, 'limit', 0);
  return opts;
}

function requireOneFunction(
  g: ReturnType<typeof loadGraph>,
  nameOrUsr: string | undefined,
  cmd: string,
): Symbol {
  if (!nameOrUsr) {
    throw new UsageError(`${cmd} 需要一个函数名/全限定名/USR 参数`);
  }
  const hits = g.resolveFunction(nameOrUsr);
  if (hits.length === 0) {
    throw new UsageError(`未找到函数: ${nameOrUsr}`);
  }
  if (hits.length > 1) {
    const names = hits.map((h) => `  ${h.qualifiedName} [${h.file}:${h.line}]`);
    throw new UsageError(`函数名有歧义，请用全限定名或 USR:\n${names.join('\n')}`);
  }
  return hits[0];
}

function reportError(cmd: string, mode: OutputMode | null, e: unknown): number {
  const usage = e instanceof UsageError;
  const code = usage ? 2 : 1;
  const message = e instanceof Error ? e.message : String(e);
  if (mode) writeJson(errorPayload(cmd, usage ? 'usage_error' : 'runtime_error', message));
  process.stderr.write(`错误: ${message}\n`);
  return code;
}

// ---- 人类可读输出（保持改造前逐字节一致） ----

interface StatsView {
  symbols: number;
  project: number;
  external: number;
  functionSymbols: number;
  callEdges: number;
  inheritEdges: number;
  translationUnits: number;
  clangVersion?: string;
  svfVersion?: string;
  edgeStats: Record<EdgeKind, number>;
  kindCounts: Record<string, number>;
  projectRoot: string;
  generatedAt: string;
}

function collectStats(g: ReturnType<typeof loadGraph>): StatsView {
  const meta = g.raw.meta;
  const syms = Object.values(g.raw.symbols);
  const proj = syms.filter((s) => !s.isExternal);
  const kindCounts: Record<string, number> = {};
  for (const s of proj) kindCounts[s.kind] = (kindCounts[s.kind] ?? 0) + 1;
  return {
    symbols: syms.length,
    project: proj.length,
    external: syms.length - proj.length,
    functionSymbols: proj.filter(isFunctionSymbol).length,
    callEdges: g.raw.callEdges.length,
    inheritEdges: g.raw.inheritEdges.length,
    translationUnits: g.raw.translationUnits.length,
    clangVersion: meta.clangVersion,
    svfVersion: meta.svfVersion,
    edgeStats: meta.edgeStats,
    kindCounts,
    projectRoot: meta.projectRoot,
    generatedAt: meta.generatedAt,
  };
}

function printStats(v: StatsView): number {
  process.stdout.write(`符号总数: ${v.symbols}（项目内 ${v.project} + 外部引用 ${v.external}）\n`);
  process.stdout.write(`函数类符号（项目内）: ${v.functionSymbols}\n`);
  process.stdout.write(
    `调用边: ${v.callEdges} (direct=${v.edgeStats.direct}, virtual-cha=${
      v.edgeStats['virtual-cha']
    }, indirect-svf=${v.edgeStats['indirect-svf']}${
      v.edgeStats['external-entry'] ? `, external-entry=${v.edgeStats['external-entry']}` : ''
    })\n`,
  );
  process.stdout.write(`继承边: ${v.inheritEdges}\n`);
  process.stdout.write(`翻译单元: ${v.translationUnits}\n`);
  process.stdout.write(`clang: ${v.clangVersion ?? '-'}  ${v.svfVersion ?? ''}\n`);
  process.stdout.write(`项目内符号分类:\n`);
  const entries = Object.entries(v.kindCounts).sort((a, b) => b[1] - a[1]);
  for (const [k, n] of entries) process.stdout.write(`  ${k}: ${n}\n`);
  return 0;
}

interface SymbolsView {
  rows: Symbol[];
  total: number;
  limit: number;
  hiddenExternal: number;
  kind?: string;
  name?: string;
  includeSystem: boolean;
}

function collectSymbols(
  g: ReturnType<typeof loadGraph>,
  flags: Map<string, string[]>,
): SymbolsView {
  const kind = flags.get('kind')?.[0];
  const name = flags.get('name')?.[0];
  const limit = parseIntFlag(flags, 'limit', 200, 'limit', 0);
  const includeSystem = flags.has('system');
  let syms = Object.values(g.raw.symbols);
  const hiddenExternal = includeSystem ? 0 : syms.filter((s) => s.isExternal).length;
  if (!includeSystem) syms = syms.filter((s) => !s.isExternal);
  if (kind) syms = syms.filter((s) => s.kind === kind);
  if (name) syms = syms.filter((s) => s.name.includes(name) || s.qualifiedName.includes(name));
  const total = syms.length;
  return {
    rows: syms.slice(0, limit),
    total,
    limit,
    hiddenExternal,
    kind,
    name,
    includeSystem,
  };
}

function printSymbols(v: SymbolsView): number {
  for (const s of v.rows) {
    process.stdout.write(
      `${s.kind.padEnd(12)} ${s.qualifiedName}  ${s.file}:${s.line}:${s.col}` +
        `${s.isDefinition ? '' : ' (decl)'}${s.isVirtual ? ' [virtual]' : ''}` +
        `${s.isExternal ? ' [外部]' : ''}\n`,
    );
  }
  process.stdout.write(
    `(共 ${v.total} 条，显示 ${v.rows.length} 条，limit=${v.limit}` +
      `${v.hiddenExternal ? `；另有 ${v.hiddenExternal} 个外部/系统符号，加 --system 查看` : ''})\n`,
  );
  return 0;
}

function printCallees(r: ReturnType<QueryEngine['callees']>, hidden: number): number {
  for (const c of r) {
    const kinds = `${c.byKind.direct ? `direct×${c.byKind.direct} ` : ''}${c.byKind['virtual-cha'] ? `virtual×${c.byKind['virtual-cha']} ` : ''}${c.byKind['indirect-svf'] ? `indirect×${c.byKind['indirect-svf']}` : ''}`.trim();
    const ext = c.callee.isExternal ? ' [外部]' : '';
    process.stdout.write(`${c.callee.qualifiedName}${ext}  [${c.callee.file}:${c.callee.line}]  ${kinds}\n`);
  }
  process.stdout.write(
    `(共 ${r.length} 个被调用者${hidden ? `；另有 ${hidden} 个外部/系统调用，加 --system 查看` : ''})\n`,
  );
  return 0;
}

function printCallers(r: ReturnType<QueryEngine['callers']>, hidden: number): number {
  for (const c of r) {
    const ext = c.caller.isExternal ? ' [外部]' : '';
    process.stdout.write(`${c.caller.qualifiedName}${ext}  [${c.caller.file}:${c.caller.line}]\n`);
  }
  process.stdout.write(
    `(共 ${r.length} 个调用者${hidden ? `；另有 ${hidden} 个外部/系统调用方，加 --system 查看` : ''})\n`,
  );
  return 0;
}

function printChain(
  paths: ReturnType<QueryEngine['chain']>,
  from: Symbol,
  to: Symbol,
): number {
  if (!paths.length) {
    process.stdout.write(`未找到 ${from.qualifiedName} -> ${to.qualifiedName} 的调用路径\n`);
    return 0;
  }
  process.stdout.write(`${from.qualifiedName} -> ${to.qualifiedName} 共 ${paths.length} 条路径:\n`);
  paths.forEach((p, i) => {
    process.stdout.write(`\n路径 ${i + 1} (${p.edges.length} 步):\n`);
    for (let j = 0; j < p.nodes.length; j++) {
      const n = p.nodes[j];
      const edge = j > 0 ? p.edges[j - 1] : null;
      const kindTag = edge ? `  <-[${edge.kind}]` : '';
      const loc = edge ? ` @${edge.callSite.file}:${edge.callSite.line}` : '';
      process.stdout.write(`  ${'  '.repeat(j)}${n.qualifiedName}${kindTag}${loc}\n`);
    }
  });
  return 0;
}

function printReach(from: Symbol, fnCount: number, edgeCount: number): number {
  process.stdout.write(`${from.qualifiedName} 可达 ${fnCount} 个函数（${edgeCount} 条边）\n`);
  return 0;
}

function printReachEntries(entryCount: number, fnCount: number, edgeCount: number): number {
  process.stdout.write(
    `从 ${entryCount} 个入口出发可达 ${fnCount} 个函数（${edgeCount} 条边）\n`,
  );
  return 0;
}

/** 解析 --kinds（仅 entries 命令用于入口类别过滤） */
function parseEntryKinds(flags: Map<string, string[]>): EntryKind[] | undefined {
  const raw = flags.get('kinds')?.[0];
  if (raw === undefined) return undefined;
  const kinds = raw.split(',').map((k) => k.trim()).filter(Boolean);
  const bad = kinds.filter((k) => !ENTRY_KINDS.includes(k as EntryKind));
  if (bad.length) {
    throw new UsageError(`未知的入口类别: ${bad.join(', ')}（可选 ${ENTRY_KINDS.join(' / ')}）`);
  }
  return kinds as EntryKind[];
}

/** def-use 行的人类可读输出：按变量分组，每组按源码位置排序 */
function printFlow(f: Symbol | null, rows: DataFlow[]): number {
  if (f) process.stdout.write(`${f.qualifiedName} 的 def-use（${rows.length} 行）:\n`);
  else process.stdout.write(`变量的 def-use（${rows.length} 行）:\n`);
  if (!rows.length) {
    process.stdout.write('  （该函数内没有可归因的 def-use 行）\n');
    return 0;
  }
  const groups = new Map<string, DataFlow[]>();
  for (const r of rows) {
    const key = r.varName ?? r.varUsr ?? '(表达式)';
    let arr = groups.get(key);
    if (!arr) groups.set(key, (arr = []));
    arr.push(r);
  }
  for (const [name, list] of groups) {
    process.stdout.write(`  ${name}:\n`);
    list.sort((a, b) => a.line - b.line || a.col - b.col);
    for (const r of list) {
      const detail = [
        r.stmtKind ? `stmt=${r.stmtKind}` : '',
        r.baseVar ? `base=${r.baseVar}` : '',
        r.fieldText ? `field=${r.fieldText}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      process.stdout.write(`    ${r.kind.padEnd(11)} ${r.file}:${r.line}:${r.col}${detail ? `  ${detail}` : ''}\n`);
    }
  }
  return 0;
}

function printEntries(rows: ReturnType<QueryEngine['entries']>): number {
  for (const e of rows) {
    const loc = e.line ? ` [${e.file}:${e.line}]` : '';
    process.stdout.write(`${e.name}  kind=${e.kind}  source=${e.source}  confidence=${e.confidence}${loc}\n`);
  }
  process.stdout.write(`(共 ${rows.length} 个入口)\n`);
  return 0;
}

// ---- 机器可读输出 ----

function emitStats(mode: OutputMode, project: string, v: StatsView): number {
  const data = {
    symbols: { total: v.symbols, project: v.project, external: v.external },
    function_symbols: v.functionSymbols,
    call_edges: { total: v.callEdges, by_kind: v.edgeStats },
    inherit_edges: v.inheritEdges,
    translation_units: v.translationUnits,
    project_root: v.projectRoot,
    generated_at: v.generatedAt,
    clang_version: v.clangVersion ?? null,
    svf_version: v.svfVersion ?? null,
    kind_counts: v.kindCounts,
  };
  if (mode === 'json') {
    writeJson({ schema_version: SCHEMA_VERSION, command: 'stats', ok: true, project, data });
  } else {
    writeNdjson([{ schema_version: SCHEMA_VERSION, command: 'stats', type: 'stats', data }]);
  }
  return 0;
}

function emitSymbols(mode: OutputMode, project: string, v: SymbolsView): number {
  const data = v.rows.map(symbolJson);
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'symbols',
      ok: true,
      project,
      data,
      meta: {
        total: v.total,
        shown: data.length,
        limit: v.limit,
        hidden_external: v.hiddenExternal,
        kind: v.kind ?? null,
        name: v.name ?? null,
        system: v.includeSystem,
      },
    });
  } else {
    writeNdjson(
      data.map((s) => ({
        schema_version: SCHEMA_VERSION,
        command: 'symbols',
        type: 'symbol',
        symbol: s,
      })),
    );
  }
  return 0;
}

function queryMeta(opts: QueryOptions) {
  return {
    system: opts.includeSystem === true,
    same_tu: opts.crossTu === false,
    edge_kinds: opts.edgeKinds ?? null,
  };
}

function emitCallees(
  mode: OutputMode,
  project: string,
  f: Symbol,
  r: ReturnType<QueryEngine['callees']>,
  hidden: number,
  opts: QueryOptions,
): number {
  const data = r.map((c) => ({
    callee: symbolJson(c.callee),
    edges: c.edges.map(edgeJson),
    by_kind: c.byKind,
  }));
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'callees',
      ok: true,
      project,
      function: symbolJson(f),
      data,
      meta: { total: data.length, hidden_external: hidden, ...queryMeta(opts) },
    });
  } else {
    writeNdjson(
      data.map((c) => ({
        schema_version: SCHEMA_VERSION,
        command: 'callees',
        type: 'callee',
        ...c,
      })),
    );
  }
  return 0;
}

function emitCallers(
  mode: OutputMode,
  project: string,
  f: Symbol,
  r: ReturnType<QueryEngine['callers']>,
  hidden: number,
  opts: QueryOptions,
): number {
  const data = r.map((c) => ({
    caller: symbolJson(c.caller),
    edges: c.edges.map(edgeJson),
    by_kind: c.byKind,
  }));
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'callers',
      ok: true,
      project,
      function: symbolJson(f),
      data,
      meta: { total: data.length, hidden_external: hidden, ...queryMeta(opts) },
    });
  } else {
    writeNdjson(
      data.map((c) => ({
        schema_version: SCHEMA_VERSION,
        command: 'callers',
        type: 'caller',
        ...c,
      })),
    );
  }
  return 0;
}

function emitChain(
  mode: OutputMode,
  project: string,
  from: Symbol,
  to: Symbol,
  paths: ReturnType<QueryEngine['chain']>,
  opts: QueryOptions,
): number {
  const data = paths.map((p) => ({
    nodes: p.nodes.map(symbolJson),
    edges: p.edges.map(edgeJson),
    kinds: p.kinds,
  }));
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'chain',
      ok: true,
      project,
      from: symbolJson(from),
      to: symbolJson(to),
      data,
      meta: {
        total: data.length,
        limit: opts.limit ?? 100,
        max_depth: opts.maxDepth ?? 16,
        ...queryMeta(opts),
      },
    });
  } else {
    writeNdjson(
      data.map((p) => ({
        schema_version: SCHEMA_VERSION,
        command: 'chain',
        type: 'path',
        ...p,
      })),
    );
  }
  return 0;
}

function emitReachEntries(
  mode: OutputMode,
  project: string,
  r: ReturnType<QueryEngine['reachableFromEntries']>,
  opts: QueryOptions,
): number {
  const data = {
    functions: r.functions.map(symbolJson),
    edges: r.edges.map(edgeJson),
  };
  const entries = r.entries.map(entryJson);
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'reach',
      ok: true,
      project,
      data,
      meta: {
        entries: entries,
        entry_count: r.entries.length,
        function_count: r.functions.length,
        edge_count: r.edges.length,
        max_depth: opts.maxDepth ?? 64,
        ...queryMeta(opts),
      },
    });
  } else {
    const records: unknown[] = [
      {
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'summary',
        entries: entries,
        function_count: r.functions.length,
        edge_count: r.edges.length,
      },
      ...r.functions.map((s) => ({
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'function',
        function: symbolJson(s),
      })),
      ...r.edges.map((e) => ({
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'edge',
        edge: edgeJson(e),
      })),
    ];
    writeNdjson(records);
  }
  return 0;
}

function dataFlowJson(r: DataFlow) {
  return {
    func_usr: r.funcUsr,
    var_usr: r.varUsr ?? null,
    var_name: r.varName ?? null,
    kind: r.kind,
    file: r.file,
    line: r.line,
    col: r.col,
    stmt_kind: r.stmtKind ?? null,
    base_var: r.baseVar ?? null,
    field_text: r.fieldText ?? null,
  };
}

function entryJson(e: ReturnType<QueryEngine['entries']>[number]) {
  return {
    func_usr: e.funcUsr,
    name: e.name,
    kind: e.kind,
    source: e.source,
    confidence: e.confidence,
    file: e.file ?? null,
    line: e.line ?? null,
  };
}

function emitFlow(
  mode: OutputMode,
  project: string,
  f: Symbol | null,
  rows: DataFlow[],
  varFilter?: string,
): number {
  const data = rows.map(dataFlowJson);
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'flow',
      ok: true,
      project,
      ...(f ? { function: symbolJson(f) } : {}),
      data,
      meta: { total: data.length, var: varFilter ?? null },
    });
  } else {
    writeNdjson(
      data.map((r) => ({
        schema_version: SCHEMA_VERSION,
        command: 'flow',
        type: 'dataflow',
        ...r,
      })),
    );
  }
  return 0;
}

function emitEntries(
  mode: OutputMode,
  project: string,
  rows: ReturnType<QueryEngine['entries']>,
  kinds?: EntryKind[],
): number {
  const data = rows.map(entryJson);
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'entries',
      ok: true,
      project,
      data,
      meta: { total: data.length, kinds: kinds ?? null },
    });
  } else {
    writeNdjson(
      data.map((r) => ({
        schema_version: SCHEMA_VERSION,
        command: 'entries',
        type: 'entry',
        ...r,
      })),
    );
  }
  return 0;
}

function emitReach(
  mode: OutputMode,
  project: string,
  f: Symbol,
  r: ReturnType<QueryEngine['reachable']>,
  opts: QueryOptions,
): number {
  const data = {
    functions: r.functions.map(symbolJson),
    edges: r.edges.map(edgeJson),
  };
  if (mode === 'json') {
    writeJson({
      schema_version: SCHEMA_VERSION,
      command: 'reach',
      ok: true,
      project,
      function: symbolJson(f),
      data,
      meta: {
        function_count: r.functions.length,
        edge_count: r.edges.length,
        max_depth: opts.maxDepth ?? 64,
        ...queryMeta(opts),
      },
    });
  } else {
    const records: unknown[] = [
      {
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'summary',
        function: symbolJson(f),
        function_count: r.functions.length,
        edge_count: r.edges.length,
      },
      ...r.functions.map((s) => ({
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'function',
        function: symbolJson(s),
      })),
      ...r.edges.map((e) => ({
        schema_version: SCHEMA_VERSION,
        command: 'reach',
        type: 'edge',
        edge: edgeJson(e),
      })),
    ];
    writeNdjson(records);
  }
  return 0;
}
