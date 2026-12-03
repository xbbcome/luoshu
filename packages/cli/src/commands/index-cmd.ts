import { cpus } from 'node:os';
import { resolve } from 'node:path';
import type {
  CallEdge,
  CodeGraph,
  DataFlow,
  EntryPoint,
  InheritEdge,
  ParamBinding,
  Symbol,
  TranslationUnit,
  UnresolvedCall,
} from '@luoshu/core';
import {
  findCompileCommands,
  parseCompileCommands,
  discoverSources,
  buildHeaderCommands,
  flipHeaderLanguage,
  type ResolvedCommand,
} from '@luoshu/clang';
import {
  resolveClang,
  runAstDump,
  runExtract,
  findExtractor,
  clangVersion,
  type ClangConfig,
} from '@luoshu/clang';
import { parseAstJson } from '@luoshu/clang';
import { GraphStore, projectPaths, SCHEMA_VERSION } from '@luoshu/store';
import { parseFlags, parseProjectArg } from '../main.js';
import {
  externalEntryEdges,
  readEntryConfig,
  resolveEntryPoints,
  type EntryHint,
} from './entry-rules.js';

interface Partial {
  symbols: Symbol[];
  callEdges: CallEdge[];
  inheritEdges: InheritEdge[];
  unresolvedCalls?: UnresolvedCall[];
  paramBindings?: ParamBinding[];
  dataFlows?: DataFlow[];
  /** 抽取器产出的操作表注册提示（C-06） */
  entryHints?: EntryHint[];
  /** R-04a：抽取器解析状态与诊断摘要（libclang KeepGoing 下错误不终止解析） */
  status?: 'ok' | 'parse-error';
  diagnostics?: {
    severity: number;
    file?: string;
    line?: number;
    col?: number;
    message: string;
  }[];
}

export async function runIndex(args: string[]): Promise<number> {
  const { projectRoot, rest } = parseProjectArg(args);
  const flags = parseFlags(rest);
  const clang = resolveClang(flags.get('clang')?.[0]);
  const indexName = flags.get('name')?.[0] ?? 'default';
  const useSvf = flags.has('svf');

  const workDir = resolve(projectRoot, '.luoshu', 'work');
  const config: ClangConfig = { clang, workDir };

  process.stdout.write(`[index] 项目: ${projectRoot}\n`);
  const ver = await clangVersion(clang).catch(() => '');
  process.stdout.write(`[index] clang: ${ver || clang}\n`);

  // 1. 编译数据库
  const ccPath = findCompileCommands(projectRoot);
  let commands: Map<string, ResolvedCommand>;
  let mode: string;
  if (ccPath) {
    commands = parseCompileCommands(ccPath);
    mode = `compile_commands.json (${ccPath})`;
  } else {
    commands = discoverSources(projectRoot);
    mode = '启发式发现（未找到 compile_commands.json）';
  }
  // 头文件模式：无任何 .c/.cpp 翻译单元时自动启用（纯头文件/.inl 库），
  // 或显式 --headers 时把 .h/.inl 作为额外 TU 一并索引。
  if (commands.size === 0) {
    const headerCmds = buildHeaderCommands(projectRoot);
    if (headerCmds.size > 0) {
      commands = headerCmds;
      mode = `头文件模式（无 .c/.cpp 翻译单元，索引 ${headerCmds.size} 个 .h/.inl）`;
    }
  } else if (flags.has('headers')) {
    const headerCmds = buildHeaderCommands(projectRoot);
    let added = 0;
    for (const [k, v] of headerCmds) {
      if (!commands.has(k)) {
        commands.set(k, v);
        added++;
      }
    }
    mode += ` + 头文件模式（追加 ${added} 个 .h/.inl）`;
  }
  process.stdout.write(`[index] 编译参数来源: ${mode}，共 ${commands.size} 个翻译单元\n`);

  // 2. 逐 TU 解析（并发）
  const entries = [...commands.values()];
  const concurrency = Math.max(1, Math.min(cpus().length, 8));
  // 优先用 libclang 抽取器（避免大项目 ast-dump OOM），缺失时回退 ast-dump
  let useExtractor = true;
  try {
    findExtractor();
  } catch {
    useExtractor = false;
    process.stdout.write('[index] 提示: 未找到 libclang 抽取器，回退 ast-dump（大项目可能内存不足）\n');
  }
  const t0 = Date.now();
  const partials: Partial[] = [];
  const tus: TranslationUnit[] = [];
  let done = 0;

  await pool(entries, concurrency, async (cc0, i) => {
    let cc = cc0;
    let r = useExtractor
      ? await runExtract(cc, config, projectRoot)
      : await runAstDump(cc, config);
    // 头文件模式：主语言解析失败时换另一种语言重试（C 头 vs C++ 头）
    if (cc.headerTU && (r.error || r.exitCode !== 0)) {
      const alt: ResolvedCommand = { ...cc, flags: flipHeaderLanguage(cc.flags) };
      const r2 = useExtractor
        ? await runExtract(alt, config, projectRoot)
        : await runAstDump(alt, config);
      if (!r2.error && r2.exitCode === 0) {
        cc = alt;
        r = r2;
      }
    }
    const tu: TranslationUnit = {
      file: cc0.file,
      flags: cc.flags,
      status: 'ok',
    };
    if (r.error) {
      tu.status = 'parse-error';
      tu.note = r.error;
      tus[i] = tu;
      return;
    }
    if (r.exitCode !== 0) {
      tu.status = 'parse-error';
      tu.note = r.stderr.slice(0, 400);
      tus[i] = tu;
      return;
    }
    try {
      const p: Partial = useExtractor
        ? (JSON.parse(r.stdout) as Partial)
        : parseAstJson(r.stdout, cc.file);
      if (p.status === 'parse-error') {
        const d = p.diagnostics?.[0];
        const rel = (f?: string): string =>
          f && f.startsWith(projectRoot + '/') ? f.slice(projectRoot.length + 1) : (f ?? '');
        tu.status = 'parse-error';
        tu.note = d
          ? `${rel(d.file)}:${d.line ?? 0}:${d.col ?? 0}: ${d.message}`.slice(0, 200)
          : '解析失败（详见诊断）';
      } else {
        partials.push(p);
      }
    } catch (e) {
      tu.status = 'parse-error';
      tu.note = (e as Error).message;
    }
    tus[i] = tu;
    done++;
    if (done % 10 === 0 || done === entries.length) {
      process.stdout.write(`\r[index] 解析进度 ${done}/${entries.length}`);
    }
  });
  process.stdout.write('\n');

  // 3. 合并
  const graph = merge(partials, tus, projectRoot, ver);

  // 4. SVF 指针分析（可选；头文件 TU 不参与位码链接分析）
  if (useSvf) {
    process.stdout.write('[index] 运行 SVF 指针分析解析间接调用 ...\n');
    try {
      const { runSvfAnalysis } = await import('@luoshu/svf');
      // R-04a：解析失败的 TU 不参与指针分析（其语义不可信，且 bitcode 可能不完整）
      const failedFiles = new Set(
        tus.filter((t) => t.status === 'parse-error').map((t) => t.file),
      );
      const svfEntries = entries.filter((e) => !e.headerTU && !failedFiles.has(e.file));
      if (svfEntries.length < entries.filter((e) => !e.headerTU).length) {
        process.stderr.write(
          `[index] SVF 跳过 ${entries.filter((e) => !e.headerTU).length - svfEntries.length} 个解析失败 TU\n`,
        );
      }
      const svf = await runSvfAnalysis(svfEntries, config, graph.symbols);
      for (const e of svf.edges) graph.callEdges.push(e);
      for (const u of svf.unresolvedCalls) graph.unresolvedCalls.push(u);
      graph.meta.edgeStats = computeEdgeStats(graph.callEdges);
      graph.meta.svfVersion = 'SVF (WPA Andersen)';
      if (svf.unresolvedCalls.length > 0) {
        const byReason: Record<string, number> = {};
        for (const u of svf.unresolvedCalls) byReason[u.reason] = (byReason[u.reason] ?? 0) + 1;
        const detail = Object.entries(byReason)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        process.stderr.write(
          `[index] SVF 未匹配调用点 ${svf.unresolvedCalls.length} 个（已写入 unresolved_calls：${detail}）\n`,
        );
      }
    } catch (e) {
      process.stderr.write(`[index] SVF 失败，跳过（仍保留 AST 结果）: ${(e as Error).message}\n`);
    }
  }

  // 5. 持久化
  const { graphFile } = projectPaths(projectRoot, indexName);
  new GraphStore(graphFile).save(graph);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  process.stdout.write(
    `[index] 完成 ${secs}s: ${Object.keys(graph.symbols).length} 符号（项目内 ${
      Object.values(graph.symbols).filter((s) => !s.isExternal).length
    } + 外部引用 ${Object.values(graph.symbols).filter((s) => s.isExternal).length}）, ` +
      `${graph.callEdges.length} 调用边 (direct=${graph.meta.edgeStats.direct}, ` +
      `virtual-cha=${graph.meta.edgeStats['virtual-cha']}, indirect-svf=${
        graph.meta.edgeStats['indirect-svf']
      }${graph.meta.edgeStats['external-entry'] ? `, external-entry=${graph.meta.edgeStats['external-entry']}` : ''}), ` +
      `${(graph.dataFlows ?? []).length} 条 def-use, ${(graph.entryPoints ?? []).length} 个入口\n`,
  );
  process.stdout.write(`[index] 图谱已保存: ${graphFile}\n`);
  return 0;
}

function merge(
  partials: Partial[],
  tus: TranslationUnit[],
  projectRoot: string,
  clangVersion: string,
): CodeGraph {
  const symbols: Record<string, Symbol> = {};
  const callEdges: CallEdge[] = [];
  const inheritEdges: InheritEdge[] = [];
  const unresolvedCalls: UnresolvedCall[] = [];
  const paramBindings: ParamBinding[] = [];
  const dataFlows: DataFlow[] = [];
  const entryHints: EntryHint[] = [];

  for (const p of partials) {
    for (const s of p.symbols) {
      const existing = symbols[s.usr];
      if (!existing) {
        symbols[s.usr] = s;
      } else if (!existing.isDefinition && s.isDefinition) {
        // 定义优先
        symbols[s.usr] = s;
      }
    }
    callEdges.push(...p.callEdges);
    inheritEdges.push(...p.inheritEdges);
    unresolvedCalls.push(...(p.unresolvedCalls ?? []));
    paramBindings.push(...(p.paramBindings ?? []));
    dataFlows.push(...(p.dataFlows ?? []));
    entryHints.push(...(p.entryHints ?? []));
  }

  // 去重调用边（相同 caller/callee/kind/callsite）
  const seen = new Set<string>();
  const dedupEdges: CallEdge[] = [];
  for (const e of callEdges) {
    const k = `${e.callerUsr}|${e.calleeUsr}|${e.kind}|${e.callSite.file}:${e.callSite.line}:${e.callSite.col}`;
    if (seen.has(k)) continue;
    seen.add(k);
    dedupEdges.push(e);
  }

  // 去重继承边（相同 derived/base，跨 TU 头文件重复解析）
  const seenInherit = new Set<string>();
  const dedupInherit: InheritEdge[] = [];
  for (const e of inheritEdges) {
    const k = `${e.derivedUsr}|${e.baseUsr}`;
    if (seenInherit.has(k)) continue;
    seenInherit.add(k);
    dedupInherit.push(e);
  }

  // 去重未解析调用点（跨 TU 头文件重复解析：位置+原因+调用方+目标名相同）
  const seenUnresolved = new Set<string>();
  const dedupUnresolved: UnresolvedCall[] = [];
  for (const u of unresolvedCalls) {
    const k = `${u.siteFile}|${u.siteLine}|${u.siteCol}|${u.reason}|${u.callerUsr ?? ''}|${u.calleeRaw ?? ''}`;
    if (seenUnresolved.has(k)) continue;
    seenUnresolved.add(k);
    dedupUnresolved.push(u);
  }

  // 去重参数绑定（同一调用点同一实参只保留一条）
  const seenBindings = new Set<string>();
  const dedupBindings: ParamBinding[] = [];
  for (const b of paramBindings) {
    const k = `${b.callerUsr}|${b.calleeUsr}|${b.callSite.file}:${b.callSite.line}:${b.callSite.col}|${b.argIndex}`;
    if (seenBindings.has(k)) continue;
    seenBindings.add(k);
    dedupBindings.push(b);
  }

  // 去重 def-use（同函数同位置同类行只保留一条；跨 TU 头文件重复解析常见）
  const seenFlows = new Set<string>();
  const dedupFlows: DataFlow[] = [];
  for (const f of dataFlows) {
    const k = `${f.funcUsr}|${f.file}|${f.line}|${f.col}|${f.kind}|${f.varUsr ?? f.varName ?? ''}|${
      f.baseVar ?? ''
    }|${f.fieldText ?? ''}`;
    if (seenFlows.has(k)) continue;
    seenFlows.add(k);
    dedupFlows.push(f);
  }

  // C-06：解析入口点，并为没有调用边的入口补 <external> 占位边
  const { config: entryConfig, error: entryConfigError } = readEntryConfig(projectRoot);
  if (entryConfigError) {
    process.stderr.write(`[index] 警告: ${entryConfigError}\n`);
  }
  const entryPoints: EntryPoint[] = resolveEntryPoints({
    symbols,
    hints: entryHints,
    config: entryConfig,
  });
  const externalEdges = externalEntryEdges(dedupEdges, entryPoints);
  dedupEdges.push(...externalEdges);

  return {
    symbols,
    callEdges: dedupEdges,
    inheritEdges: dedupInherit,
    unresolvedCalls: dedupUnresolved,
    paramBindings: dedupBindings,
    dataFlows: dedupFlows,
    entryPoints,
    translationUnits: tus,
    meta: {
      projectRoot,
      generatedAt: new Date().toISOString(),
      clangVersion,
      schemaVersion: SCHEMA_VERSION,
      edgeStats: computeEdgeStats(dedupEdges),
      symbolStats: computeSymbolStats(symbols),
    },
  };
}

function computeEdgeStats(edges: CallEdge[]) {
  const s: Record<string, number> = { direct: 0, 'virtual-cha': 0, 'indirect-svf': 0 };
  for (const e of edges) s[e.kind] = (s[e.kind] ?? 0) + 1;
  return s;
}

function computeSymbolStats(symbols: Record<string, Symbol>) {
  const s: Record<string, number> = {};
  for (const sym of Object.values(symbols)) {
    s[sym.kind] = (s[sym.kind] ?? 0) + 1;
  }
  return s;
}

async function pool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}
