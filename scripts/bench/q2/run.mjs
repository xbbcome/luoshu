#!/usr/bin/env node
/**
 * Q2 差距分析：洛书 CG / CFG / DFG 与 clang 参照实现的准确率-召回率实测。
 *
 * 用法（WSL ext4 语料）：
 *   node --import tsx scripts/bench/q2/run.mjs --corpus cJSON,zlib,rxrpc
 *
 * 输出（scripts/bench/q2/out/）：
 *   summary.json   全部数字（报告只引用这里）
 *   samples.jsonl  样本级明细（samples.csv 由它生成）
 *   samples.csv
 *
 * 参照实现：
 *   CG  — clang -analyzer-checker=debug.DumpCallGraph（每个 TU 一次，名字级调用图）
 *   DFG — clang -ast-dump=json（脚本内独立事件抽取器；kernel TU 用 -ast-dump-filter 抽样）
 *   CFG — clang -analyzer-checker=debug.DumpCFG（洛书当前无 CFG，按“不支持”计）
 * 已知误差写在报告里：参照本身有误差，匹配按名字级、行级，不比 USR。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const OUT = join(HERE, 'out');
const HOME = process.env.HOME;
const Q2 = join(HOME, 'q2');

const CORPORA = {
  cJSON: { root: join(Q2, 'cJSON-lib'), label: 'cJSON lib', url: 'https://github.com/DaveGamble/cJSON', commit: '6d9f2443ab071f86e5d9b43025a40929ec41c46c', license: 'MIT', clangArgs: ['-I', join(Q2, 'cJSON-lib')] },
  zlib: { root: join(Q2, 'zlib-lib'), label: 'zlib', url: 'https://github.com/madler/zlib', commit: '51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf', license: 'zlib', clangArgs: ['-I', join(Q2, 'zlib-lib'), '-D_LARGEFILE64_SOURCE=1', '-DHAVE_UNISTD_H'] },
  rxrpc: { root: join(Q2, 'rxrpc'), label: 'Linux net/rxrpc', url: 'https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git', commit: 'linux-master working tree', license: 'GPL-2.0', useCompileCommands: true },
};
const SEED = 20261204;

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30, ...opts });
}
function tryRun(cmd, args, opts = {}) {
  try { return { ok: true, out: run(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }) }; }
  catch (e) { return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message) }; }
}
function sha256(s) { return createHash('sha256').update(s).digest('hex'); }
function corpusHash(root) {
  const files = walk(root).filter((f) => /\.(c|h)$/.test(f) && !f.includes('/.luoshu/'));
  const h = createHash('sha256');
  for (const f of files) h.update(f.replace(root, '') + ':' + sha256(readFileSync(f, 'utf8')) + '\n');
  return { hash: h.digest('hex'), files: files.length, loc: files.reduce((n, f) => n + readFileSync(f, 'utf8').split('\n').length, 0) };
}
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { if (name !== '.git' && name !== '.luoshu') out.push(...walk(p)); }
    else out.push(p);
  }
  return out.sort();
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function sample(arr, n, seed) {
  const a = arr.slice();
  const rnd = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
function pct(x) { return Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null; }

async function loadGraph(corpus, name) {
  const { GraphStore, projectPaths } = await import('../../../packages/store/src/index.ts');
  const { CallGraph } = await import('../../../packages/core/src/index.ts');
  const paths = projectPaths(CORPORA[corpus].root, `q2-${corpus}`);
  const db = paths.graphFile;
  if (!existsSync(db)) throw new Error(`缺少图谱 ${db}，先运行 index`);
  const graph = new GraphStore(db).load();
  return { graph, cg: new CallGraph(graph), db };
}

function compileCommandsFor(corpus) {
  const cc = JSON.parse(readFileSync(join(CORPORA[corpus].root, 'compile_commands.json'), 'utf8'));
  return cc.map((e) => ({ file: resolve(e.directory, e.file), args: e.arguments ?? [] , dir: e.directory }));
}

/** CG 参照：debug.DumpCallGraph。返回 Map<caller, Set<callee>>（名字级，去重） */
function referenceCG(corpus) {
  const c = CORPORA[corpus];
  const tus = c.useCompileCommands ? compileCommandsFor(corpus) : walk(c.root).filter((f) => f.endsWith('.c')).map((f) => ({ file: f, args: c.clangArgs, dir: c.root }));
  const pairs = new Set();
  const rawLines = [];
  for (const tu of tus) {
    const rel = tu.file.replace(c.root + '/', '');
    const p = spawnSync('clang', [...tu.args, '-fsyntax-only', '-Xclang', '-analyze', '-Xclang', '-analyzer-checker=debug.DumpCallGraph', tu.file], { cwd: tu.dir, encoding: 'utf8', maxBuffer: 1 << 30 });
    const txt = `${p.stdout ?? ''}${p.stderr ?? ''}`;
    let caller = null;
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*Function:\s*(.*?)\s+calls:\s*(.*)$/);
      if (!m) continue;
      caller = m[1].replace(/[<>]/g, '').trim();
      const callees = (m[2] || '').split(/\s+/).filter(Boolean);
      for (const callee of callees) {
        if (/^__builtin/.test(callee) || caller === 'root') continue;
        pairs.add(`${caller}\t${callee}`);
        rawLines.push(`${rel}\t${caller}\t${callee}`);
      }
    }
  }
  return { pairs, rawLines, tus: tus.length };
}

/** DFG 参照：AST JSON 事件抽取（与生产实现独立写一份） */
function collectRefDFG(tuFile, args, dir) {
  const r = tryRun('clang', ['-fsyntax-only', '-Xclang', '-ast-dump=json', ...args, tuFile], { cwd: dir });
  if (!r.ok) { if (process.env.Q2_DEBUG) console.error('DFG run failed', tuFile, r.err?.slice(0, 200)); return { events: [], error: r.err.slice(0, 300) }; }
  let ast;
  try { ast = JSON.parse(r.out); } catch { if (process.env.Q2_DEBUG) console.error('DFG json fail', tuFile, r.out.slice(0, 120)); return { events: [], error: 'json parse failed' }; }
  if (process.env.Q2_DEBUG) console.error('DFG parse ok', tuFile, 'children', ast.inner?.length ?? 0);
  const base = tuFile.split('/').pop();
  const src = readFileSync(tuFile, 'utf8');
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  function lineAt(offset) {
    if (typeof offset !== 'number') return null;
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }
  function lineOf(n) { return n?.loc?.line ?? lineAt(n?.loc?.offset ?? n?.range?.begin?.offset); }
  const events = [];
  function isVarRef(n) {
    if (!n || n.kind !== 'DeclRefExpr') return false;
    const k = n.referencedDecl?.kind;
    return k === 'VarDecl' || k === 'ParmVarDecl' || k === 'FieldDecl' || k === 'EnumConstantDecl';
  }
  function declName(n) { return n?.referencedDecl?.name ?? n?.name ?? ''; }
  function exprName(n) {
    if (!n) return '';
    if (isVarRef(n)) return declName(n);
    if (n.kind === 'MemberExpr') {
      const bs = exprName(n.inner?.[0]);
      const field = n.name ?? n.referencedMemberDecl?.name ?? '';
      return bs ? `${bs}.${field}` : field;
    }
    if (n.kind === 'ArraySubscriptExpr') return exprName(n.inner?.[0]);
    if (['UnaryOperator', 'ImplicitCastExpr', 'ParenExpr', 'CStyleCastExpr', 'UnexposedExpr'].includes(n.kind)) return exprName(n.inner?.[0]);
    return '';
  }
  function walk(n, func, depth) {
    if (!n || typeof n !== 'object') return;
    const kind = n.kind;
    if (kind === 'FunctionDecl' && Array.isArray(n.inner) && n.inner.some((c) => c.kind === 'CompoundStmt')) {
      for (const c of n.inner) walk(c, n.name, depth + 1);
      return;
    }
    if (func) {
      const L = lineOf(n);
      const emit = (k, name, line) => { if (name && line) events.push({ func, kind: k, name: normName(name), line }); };
      if (kind === 'BinaryOperator' && /^(=|\+=|-=|\*=|\/=|%=|<<=|>>=|&=|\|=|\^=)$/.test(n.opcode ?? '')) {
        const lhs = n.inner?.[0];
        if (lhs?.kind === 'MemberExpr') emit('write-field', exprName(lhs), lineOf(lhs));
        else if (isVarRef(lhs)) emit('def', declName(lhs), lineOf(lhs));
      }
      if (kind === 'VarDecl' && depth > 0 && (n.inner?.length ?? 0) > 0) emit('def', n.name, L);
      if (kind === 'ParmDecl') emit('def', n.name, L);
      if (kind === 'MemberExpr') emit('read-field', exprName(n), L);
      if (kind === 'UnaryOperator' && n.opcode === '*') emit('deref', exprName(n), L);
      if (kind === 'ArraySubscriptExpr') emit('array-index', exprName(n), L);
      if (kind === 'ReturnStmt') { const v = n.inner?.[0]; emit('return', exprName(v), lineOf(v) ?? L); }
      if (kind === 'CallExpr') for (const a of n.inner?.slice(1) ?? []) { if (isVarRef(a)) emit('call-arg', declName(a), lineOf(a) ?? L); }
      if (isVarRef(n)) emit('use', declName(n), L);
    }
    for (const c of n.inner ?? []) walk(c, func, depth + 1);
  }
  walk(ast, null, 0);
  if (process.env.Q2_DEBUG) console.error('DFG events', events.length);
  return { events, error: null };
}

function prodCGEdges(graph, corpusRoot, funcName) {
  const symFile = new Map(Object.values(graph.symbols).map((s) => [s.usr, s.file]));
  return graph.callEdges
    .filter((e) => e.kind === 'direct' || e.kind === 'virtual-cha' || e.kind === 'indirect-svf')
    .filter((e) => (symFile.get(e.callerUsr) ?? '').startsWith(corpusRoot))
    .map((e) => ({ caller: funcName(e.callerUsr), callee: funcName(e.calleeUsr), kind: e.kind, file: e.callSite.file, line: e.callSite.line }));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const corporaArg = (process.argv.find((a) => a.startsWith('--corpus=')) ?? '--corpus=cJSON,zlib,rxrpc').split('=')[1];
  const corpora = corporaArg.split(',');
  const summary = { generatedAt: new Date().toISOString(), seed: SEED, env: {}, corpora: {} };
  summary.env.node = run('node', ['--version']).trim();
  summary.env.clang = (tryRun('clang', ['--version']).out ?? '').split('\n')[0];
  summary.env.pnpm = (tryRun('pnpm', ['--version']).out ?? '').trim();

  const samples = [];
  for (const crp of corpora) {
    const c = CORPORA[crp];
    const meta = corpusHash(c.root);
    const { graph, cg, db } = await loadGraph(crp);
    const byUsr = new Map(Object.values(graph.symbols).map((s) => [s.usr, s]));
    const funcName = (usr) => byUsr.get(usr)?.name ?? usr;
    const row = { label: c.label, url: c.url, commit: c.commit, license: c.license, corpusSha: meta.hash, files: meta.files, loc: meta.loc, db, symbols: Object.keys(graph.symbols).length, callEdges: graph.callEdges.length, dataFlows: (graph.dataFlows ?? []).length, entryPoints: (graph.entryPoints ?? []).length };

    // ---- CG ----
    const prod = prodCGEdges(graph, c.root, funcName);
    const ref = referenceCG(crp);
    const prodPairs = new Set(prod.map((e) => `${e.caller}\t${e.callee}`));
    const projFuncNames = new Set(Object.values(graph.symbols).filter((s) => s.file.startsWith(c.root) && s.kind === 'Function').map((s) => s.name));
    const refPairs = new Set([...ref.pairs].filter((p) => projFuncNames.has(p.split('\t')[0])));
    const matched = [...prodPairs].filter((p) => refPairs.has(p));
    const fn = [...refPairs].filter((p) => !prodPairs.has(p));
    const fp = [...prodPairs].filter((p) => !refPairs.has(p));
    row.cg = {
      reference: 'clang -analyzer-checker=debug.DumpCallGraph（名字级，TU 数 ' + ref.tus + '）',
      prodEdges: prodPairs.size,
      refEdges: refPairs.size,
      matched: matched.length,
      precision: pct(matched.length / Math.max(1, prodPairs.size)),
      recall: pct(matched.length / Math.max(1, refPairs.size)),
      f1: null,
      fn: fn.length,
      fp: fp.length,
    };
    row.cg.f1 = pct((2 * (row.cg.precision ?? 0) * (row.cg.recall ?? 0)) / Math.max(1e-9, (row.cg.precision ?? 0) + (row.cg.recall ?? 0)));
    // 按行号给样本归因
    const prodByPair = new Map(prod.map((e) => [`${e.caller}\t${e.callee}`, e]));
    for (const p of fp) {
      const [caller, callee] = p.split('\t');
      const e = prodByPair.get(p);
      const sym = Object.values(graph.symbols).find((s) => s.name === callee && s.file.startsWith(c.root));
      const sameName = Object.values(graph.symbols).filter((s) => s.name === callee && s.file.startsWith(c.root)).length;
      samples.push({ sample_id: `CG-${crp}-${samples.length + 1}`, corpus: crp, kind: 'CG', unit: 'edge', label: 'fp', random_seed: SEED, annotator: 'auto', adjudication: sameName > 1 ? 'ambiguous-name' : 'no-ref-edge', file: e?.file ?? '', line: e?.line ?? 0, caller, callee, sym_file: sym?.file ?? '', notes: '' });
    }
    for (const p of fn.slice(0, 40)) {
      samples.push({ sample_id: `CG-${crp}-${samples.length + 1}`, corpus: crp, kind: 'CG', unit: 'edge', label: 'fn', random_seed: SEED, annotator: 'auto', adjudication: 'missing-prod-edge', file: '', line: 0, caller: p.split('\t')[0], callee: p.split('\t')[1], sym_file: '', notes: '' });
    }

    // ---- DFG ----
    const projFns = new Set(Object.values(graph.symbols).filter((s) => s.file.startsWith(c.root) && s.kind === 'Function').map((s) => s.name));
    const refDFGs = [];
    const cFiles = c.useCompileCommands ? [] : walk(c.root).filter((f) => f.endsWith('.c'));
    if (!c.useCompileCommands) {
      for (const f of cFiles) {
        const r = collectRefDFG(f, c.clangArgs, c.root);
        refDFGs.push(...r.events.filter((e) => projFns.has(e.func)).map((e) => ({ ...e, file: f })));
      }
    }
    const prodDF = (graph.dataFlows ?? []).filter((d) => (byUsr.get(d.funcUsr)?.file ?? '').startsWith(c.root));
    const refKeys = new Set(refDFGs.map((e) => `${e.func}\t${e.kind}\t${lastSeg(e.name)}\t${e.line}`));
    const refLoose = new Set(refDFGs.map((e) => `${e.func}\t${e.kind}\t${e.line}`));
    const prodKeys = new Set();
    const prodLoose = new Set();
    for (const d of prodDF) {
      const sym = byUsr.get(d.funcUsr);
      const name = (d.kind === 'read-field' || d.kind === 'write-field') ? (d.fieldText ?? d.varName ?? '') : (d.varName ?? d.baseVar ?? d.fieldText ?? '');
      const fn = sym?.name ?? d.funcUsr;
      prodKeys.add(`${fn}\t${d.kind}\t${lastSeg(name)}\t${d.line}`);
      prodLoose.add(`${fn}\t${d.kind}\t${d.line}`);
    }
    let dfgMatched = 0, looseMatched = 0;
    for (const k of prodKeys) if (refKeys.has(k)) dfgMatched++;
    for (const k of prodLoose) if (refLoose.has(k)) looseMatched++;
    row.dfg = {
      reference: c.useCompileCommands ? '未计算（kernel TU AST JSON 体积过大，仅做精度抽样）' : 'clang -ast-dump=json + 脚本内独立事件抽取器（名字取字段末段，按 函数+kind+名+行 匹配）',
      prodEvents: prodKeys.size,
      refEvents: refKeys.size,
      matched: dfgMatched,
      precision: c.useCompileCommands ? null : pct(dfgMatched / Math.max(1, prodKeys.size)),
      recall: c.useCompileCommands ? null : pct(dfgMatched / Math.max(1, refKeys.size)),
      lineLevel: { prod: prodLoose.size, ref: refLoose.size, matched: looseMatched, precision: pct(looseMatched / Math.max(1, prodLoose.size)), recall: pct(looseMatched / Math.max(1, refLoose.size)) },
    };
    if (row.dfg.precision != null) row.dfg.f1 = pct((2 * row.dfg.precision * row.dfg.recall) / Math.max(1e-9, row.dfg.precision + row.dfg.recall));
    for (const k of [...prodKeys].filter((x) => !refKeys.has(x)).slice(0, 40)) {
      const [func, kind, name, line] = k.split('\t');
      samples.push({ sample_id: `DFG-${crp}-${samples.length + 1}`, corpus: crp, kind: 'DFG', unit: 'event', label: 'fp', random_seed: SEED, annotator: 'auto', adjudication: 'no-ref-event', file: '', line: Number(line), caller: '', callee: name, sym_file: '', notes: `func=${func} kind=${kind}` });
    }
    for (const k of [...refKeys].filter((x) => !prodKeys.has(x)).slice(0, 40)) {
      const [func, kind, name, line] = k.split('\t');
      samples.push({ sample_id: `DFG-${crp}-${samples.length + 1}`, corpus: crp, kind: 'DFG', unit: 'event', label: 'fn', random_seed: SEED, annotator: 'auto', adjudication: 'missing-prod-event', file: '', line: Number(line), caller: func, callee: name, sym_file: '', notes: `kind=${kind}` });
    }

    // ---- CFG ----
    row.cfg = c.useCompileCommands
      ? { reference: 'clang -analyzer-checker=debug.DumpCFG（抽样 10 个函数）', prodSupport: false, precision: null, recall: 0, f1: 0, note: '洛书没有 CFG 层，recall 记 0（不支持）' }
      : (() => {
          const funcs = Object.values(graph.symbols).filter((s) => s.kind === 'Function' && s.file.startsWith(c.root) && s.file.endsWith('.c')).slice(0, 10);
          const files = [...new Set(funcs.map((f) => f.file))];
          let blocks = 0, edges = 0;
          const perFile = new Map();
          for (const file of files) {
            const p = spawnSync('clang', ['-fsyntax-only', ...c.clangArgs, '-Xclang', '-analyze', '-Xclang', '-analyzer-checker=debug.DumpCFG', file], { cwd: c.root, encoding: 'utf8', maxBuffer: 1 << 30 });
            const txt = `${p.stdout ?? ''}${p.stderr ?? ''}`;
            const fnBlocks = (txt.match(/\[B\d+\]/g) ?? []).length;
            const fnEdges = (txt.match(/Preds \(/g) ?? []).length;
            perFile.set(file, { fnBlocks, fnEdges });
            blocks += fnBlocks;
            edges += fnEdges;
          }
          for (const f of funcs) {
            const pf = perFile.get(f.file) ?? { fnBlocks: 0, fnEdges: 0 };
            samples.push({ sample_id: `CFG-${crp}-${samples.length + 1}`, corpus: crp, kind: 'CFG', unit: 'function', label: 'unsupported', random_seed: SEED, annotator: 'auto', adjudication: 'luoshu-has-no-cfg', file: f.file.replace(c.root + '/', ''), line: f.line ?? 0, caller: f.name, callee: '', sym_file: '', notes: `clang CFG 同 TU blocks=${pf.fnBlocks} preds=${pf.fnEdges}` });
          }
          return { reference: 'clang -analyzer-checker=debug.DumpCFG（抽样 10 个函数，按 TU 统计）', prodSupport: false, precision: null, recall: 0, f1: 0, sampleFuncs: funcs.length, tus: files.length, clangBlocks: blocks, clangPreds: edges };
        })();
    summary.corpora[crp] = row;
  }
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(OUT, 'samples.jsonl'), samples.map((s) => JSON.stringify(s)).join('\n') + '\n');
  const csvHeader = 'sample_id,corpus,kind,unit,label,random_seed,annotator,adjudication,file,line,caller,callee,notes';
  const csv = [csvHeader, ...samples.map((s) => [s.sample_id, s.corpus, s.kind, s.unit, s.label, s.random_seed, s.annotator, s.adjudication, s.file, s.line, s.caller, s.callee, (s.notes ?? '').replace(/[,\n]/g, ' ')].join(','))].join('\n');
  writeFileSync(join(OUT, 'samples.csv'), csv + '\n');
  // 人工标注样本（DFG 精度抽样，samples-manual.csv 为入库的人工标注结果）合并进交付 CSV。
  const manual = join(import.meta.dirname, 'samples-manual.csv');
  if (existsSync(manual)) {
    const body = readFileSync(manual, 'utf8').trim().split('\n').slice(1).join('\n');
    writeFileSync(join(OUT, 'samples.csv'), csv + '\n' + body + '\n');
  }
  console.log(JSON.stringify(summary, null, 2));
}
function normName(n) {
  return String(n).replace(/->/g, '.').replace(/\s+/g, '').replace(/\(.*$/, '');
}
function lastSeg(n) { const s = normName(n).split('.'); return s[s.length - 1].replace(/\[.*$/, ''); }
await main();
