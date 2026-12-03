import type { EdgeKind, QueryOptions, Symbol } from '@luoshu/core';
import { isFunctionSymbol, QueryEngine } from '@luoshu/core';
import { loadGraph } from './load.js';
import { parseFlags, parseProjectArg } from '../main.js';

const EDGE_KINDS: EdgeKind[] = ['direct', 'virtual-cha', 'indirect-svf'];
/** 不带值的布尔 flag（位置参数解析时不能吞掉它们后面的参数） */
const BOOL_FLAGS = new Set(['--system', '--same-tu']);

export async function runQuery(cmd: string, args: string[]): Promise<number> {
  const { projectRoot, rest } = parseProjectArg(args);
  const flags = parseFlags(rest);

  // 解析位置参数（跳过 flags 及其值）
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      if (!BOOL_FLAGS.has(a)) i++; // 跳过 flag 的值
      continue;
    }
    positional.push(a);
  }

  const g = loadGraph(projectRoot);
  const q = new QueryEngine(g);
  const opts: QueryOptions = parseQueryOptions(flags);

  switch (cmd) {
    case 'stats':
      return printStats(g);
    case 'symbols':
      return printSymbols(g, flags);
    case 'callees': {
      const f = requireOneFunction(g, positional[0], cmd);
      const r = q.callees(f.usr, opts);
      return printCallees(r, q.hiddenExternalCallees(f.usr, opts));
    }
    case 'callers': {
      const f = requireOneFunction(g, positional[0], cmd);
      const r = q.callers(f.usr, opts);
      return printCallers(r, q.hiddenExternalCallers(f.usr, opts));
    }
    case 'chain': {
      const from = requireOneFunction(g, positional[0], 'chain');
      const to = requireOneFunction(g, positional[1], 'chain');
      const paths = q.chain(from.usr, to.usr, opts);
      return printChain(paths, from, to);
    }
    case 'reach': {
      const f = requireOneFunction(g, positional[0], 'reach');
      const r = q.reachable(f.usr, opts);
      return printReach(f, r.functions.length, r.edges.length);
    }
    default:
      return 2;
  }
}

function parseQueryOptions(flags: Map<string, string[]>): QueryOptions {
  const opts: QueryOptions = {};
  const kinds = flags.get('kinds')?.[0];
  if (kinds) {
    opts.edgeKinds = kinds.split(',').filter((k): k is EdgeKind => EDGE_KINDS.includes(k as EdgeKind));
  }
  if (flags.has('system')) opts.includeSystem = true;
  if (flags.has('same-tu')) opts.crossTu = false;
  const md = flags.get('max-depth')?.[0];
  if (md) opts.maxDepth = parseInt(md, 10);
  const lim = flags.get('limit')?.[0];
  if (lim) opts.limit = parseInt(lim, 10);
  return opts;
}

function requireOneFunction(g: ReturnType<typeof loadGraph>, nameOrUsr: string, cmd: string): Symbol {
  if (!nameOrUsr) {
    throw new Error(`${cmd} 需要一个函数名/全限定名/USR 参数`);
  }
  const hits = g.resolveFunction(nameOrUsr);
  if (hits.length === 0) {
    throw new Error(`未找到函数: ${nameOrUsr}`);
  }
  if (hits.length > 1) {
    const names = hits.map((h) => `  ${h.qualifiedName} [${h.file}:${h.line}]`);
    throw new Error(`函数名有歧义，请用全限定名或 USR:\n${names.join('\n')}`);
  }
  return hits[0];
}

function printStats(g: ReturnType<typeof loadGraph>): number {
  const meta = g.raw.meta;
  const syms = Object.values(g.raw.symbols);
  const proj = syms.filter((s) => !s.isExternal);
  const ext = syms.length - proj.length;
  const funcs = proj.filter(isFunctionSymbol).length;
  process.stdout.write(`符号总数: ${syms.length}（项目内 ${proj.length} + 外部引用 ${ext}）\n`);
  process.stdout.write(`函数类符号（项目内）: ${funcs}\n`);
  process.stdout.write(`调用边: ${g.raw.callEdges.length} (direct=${meta.edgeStats.direct}, virtual-cha=${meta.edgeStats['virtual-cha']}, indirect-svf=${meta.edgeStats['indirect-svf']})\n`);
  process.stdout.write(`继承边: ${g.raw.inheritEdges.length}\n`);
  process.stdout.write(`翻译单元: ${g.raw.translationUnits.length}\n`);
  process.stdout.write(`clang: ${meta.clangVersion ?? '-'}  ${meta.svfVersion ?? ''}\n`);
  process.stdout.write(`项目内符号分类:\n`);
  const stats: Record<string, number> = {};
  for (const s of proj) stats[s.kind] = (stats[s.kind] ?? 0) + 1;
  const entries = Object.entries(stats).sort((a, b) => b[1] - a[1]);
  for (const [k, n] of entries) process.stdout.write(`  ${k}: ${n}\n`);
  return 0;
}

function printSymbols(g: ReturnType<typeof loadGraph>, flags: Map<string, string[]>): number {
  const kind = flags.get('kind')?.[0];
  const name = flags.get('name')?.[0];
  const limit = parseInt(flags.get('limit')?.[0] ?? '200', 10);
  const includeSystem = flags.has('system');
  let syms = Object.values(g.raw.symbols);
  const hiddenExternal = includeSystem ? 0 : syms.filter((s) => s.isExternal).length;
  if (!includeSystem) syms = syms.filter((s) => !s.isExternal);
  if (kind) syms = syms.filter((s) => s.kind === kind);
  if (name) syms = syms.filter((s) => s.name.includes(name) || s.qualifiedName.includes(name));
  const total = syms.length;
  syms = syms.slice(0, limit);
  for (const s of syms) {
    process.stdout.write(
      `${s.kind.padEnd(12)} ${s.qualifiedName}  ${s.file}:${s.line}:${s.col}` +
        `${s.isDefinition ? '' : ' (decl)'}${s.isVirtual ? ' [virtual]' : ''}` +
        `${s.isExternal ? ' [外部]' : ''}\n`,
    );
  }
  process.stdout.write(
    `(共 ${total} 条，显示 ${syms.length} 条，limit=${limit}` +
      `${hiddenExternal ? `；另有 ${hiddenExternal} 个外部/系统符号，加 --system 查看` : ''})\n`,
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
