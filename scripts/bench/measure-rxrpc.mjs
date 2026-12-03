#!/usr/bin/env node
/**
 * 在已建好的洛书图谱上采集三项度量（完整性 / 准确性 / 丰富性）。
 *
 * 用法：
 *   node scripts/bench/measure-rxrpc.mjs                          # 默认 D:\code-space\rxrpc\.luoshu\default.graph.db
 *   node scripts/bench/measure-rxrpc.mjs --db <path> --corpus D:\code-space\rxrpc --sample 30
 *
 * 说明：
 *   - 只读打开图谱（node:sqlite readOnly），不改任何数据。
 *   - 「准确性」用规则校验：抽样直接调用边，检查调用点所在源码行是否出现被调函数名；
 *     这是低成本交叉核对，不是人工逐条确认，报告里必须写明口径。
 *   - 「未解析调用点」当前图谱不落地（G-15），只能用间接边数量/覆盖作代理，报告里注明。
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const dbPath = arg('db', 'D:\\code-space\\rxrpc\\.luoshu\\rxrpc.graph.db');
const corpus = arg('corpus', 'D:\\code-space\\rxrpc');
const sample = Number(arg('sample', '30'));

if (!existsSync(dbPath)) {
  console.error(`[measure] 找不到图谱: ${dbPath}（先跑 scripts/bench/index-rxrpc.mjs）`);
  process.exit(2);
}
if (!existsSync(join(corpus, 'compile_commands.json'))) {
  console.error(`[measure] 找不到语料: ${corpus}\\compile_commands.json`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(tmpdir(), 'luoshu-bench', stamp);
mkdirSync(outDir, { recursive: true });

const db = new DatabaseSync(dbPath, { readOnly: true });
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);

const symbolTotal = one('SELECT COUNT(*) c FROM symbols').c;
const externalTotal = one('SELECT COUNT(*) c FROM symbols WHERE is_external = 1').c;
const symbolByKind = all('SELECT kind, COUNT(*) c FROM symbols GROUP BY kind ORDER BY c DESC');
const funByKind = all('SELECT kind, COUNT(*) c FROM symbols WHERE is_external = 0 GROUP BY kind ORDER BY c DESC');

const edgeByKind = all('SELECT kind, COUNT(*) c FROM call_edges GROUP BY kind');
const edgeTotal = edgeByKind.reduce((s, r) => s + r.c, 0);
const noSite = one("SELECT COUNT(*) c FROM call_edges WHERE file = '' OR line = 0").c;
const danglingCaller = one(
  'SELECT COUNT(*) c FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.caller_usr)',
).c;
const danglingCallee = one(
  'SELECT COUNT(*) c FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.callee_usr)',
).c;
const pointsToFilled = one('SELECT COUNT(*) c FROM call_edges WHERE points_to_set IS NOT NULL').c;
const indirectViaFilled = one('SELECT COUNT(*) c FROM call_edges WHERE indirect_var IS NOT NULL OR indirect_value IS NOT NULL').c;
const inheritTotal = one('SELECT COUNT(*) c FROM inherit_edges').c;
const tuByStatus = all('SELECT status, COUNT(*) c FROM translation_units GROUP BY status ORDER BY c DESC');
const meta = Object.fromEntries(all('SELECT key, value FROM meta').map((r) => [r.key, r.value]));

// 准确性：抽样直接调用边，检查调用点源码行是否出现被调函数名
const sampleRows = all(
  `SELECT e.id, e.caller_usr, e.callee_usr, e.file, e.line, e.col,
          sc.name AS callee_name, sc.qualified_name AS callee_qn,
          sr.name AS caller_name, sr.qualified_name AS caller_qn
     FROM call_edges e
     JOIN symbols sc ON sc.usr = e.callee_usr
     JOIN symbols sr ON sr.usr = e.caller_usr
    WHERE e.kind = 'direct' AND e.file <> '' AND e.line > 0
    ORDER BY e.id LIMIT ?`,
  sample,
);
const cache = new Map();
/**
 * 图谱里的源码路径是 WSL 形式（/mnt/d/...）：
 * - 在 Windows 上读文件前转回盘符路径（D:\...）；
 * - 在 WSL/Linux 上 /mnt/d/... 可直接读，原样使用。
 * 否则在 WSL 里跑会全部读不到源码，把准确性误报成 0。
 */
function toReadablePath(p) {
  if (process.platform === 'win32') {
    const m = /^\/mnt\/([a-z])\/(.*)$/.exec(p);
    if (m) return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
  }
  return p;
}
function sourceLine(file, line) {
  if (!cache.has(file)) {
    try {
      cache.set(file, readFileSync(toReadablePath(file), 'utf8').split(/\r?\n/));
    } catch {
      cache.set(file, null);
    }
  }
  const lines = cache.get(file);
  return lines && line >= 1 && line <= lines.length ? lines[line - 1] : null;
}
const checks = sampleRows.map((r) => {
  const text = sourceLine(r.file, r.line);
  const name = r.callee_name;
  const hit = text != null && text.includes(name);
  return { id: r.id, file: r.file, line: r.line, callee: r.callee_qn || r.callee_name, hit, text: text ?? '(unreadable)' };
});
const hitCount = checks.filter((c) => c.hit).length;
const accuracy = {
  method: '抽样直接调用边（按 id 取前 N 条），检查调用点源码行是否包含被调函数简单名',
  sample: checks.length,
  hit: hitCount,
  rate: checks.length ? +(hitCount / checks.length).toFixed(4) : null,
  note: '规则校验，仅能发现明显错位/错配，不能替代人工逐条确认',
};

const result = {
  dbPath,
  corpus,
  generatedAt: new Date().toISOString(),
  completeness: {
    translationUnits: tuByStatus,
    edgeCounts: Object.fromEntries(edgeByKind.map((r) => [r.kind, r.c])),
    edgeTotal,
    danglingCaller,
    danglingCallee,
    noCallSiteEdges: noSite,
    indirectViaFilled,
    pointsToSetFilled: pointsToFilled,
    inheritEdges: inheritTotal,
    unresolvedCallSites: '未落地（G-15 缺口），以间接边数量/覆盖代理，不能给出精确值',
  },
  accuracy,
  richness: {
    symbolTotal,
    externalSymbols: externalTotal,
    projectSymbols: symbolTotal - externalTotal,
    symbolByKind,
    projectSymbolByKind: funByKind,
    queryableCategories: {
      symbols: symbolTotal > 0,
      callEdges: edgeTotal > 0,
      edgeKinds: edgeByKind.map((r) => r.kind),
      callSites: edgeTotal - noSite > 0,
      inheritEdges: inheritTotal > 0,
      translationUnits: tuByStatus.length > 0,
      meta: Object.keys(meta).length > 0,
      pointsToSet: pointsToFilled > 0,
      indirectVia: indirectViaFilled > 0,
    },
    meta,
  },
  accuracySamples: checks,
};

const jsonPath = join(outDir, 'metrics.json');
writeFileSync(jsonPath, JSON.stringify(result, null, 2), 'utf8');

console.log('[measure] 完整性');
console.log(`  翻译单元: ${JSON.stringify(tuByStatus)}`);
console.log(`  调用边: ${edgeTotal} ${JSON.stringify(result.completeness.edgeCounts)}`);
console.log(`  悬空边: caller=${danglingCaller} callee=${danglingCallee}；无调用点: ${noSite}；indirectVia 填充: ${indirectViaFilled}；points_to_set 填充: ${pointsToFilled}`);
console.log('[measure] 准确性');
console.log(`  规则抽样 ${accuracy.sample} 条，命中 ${accuracy.hit}（${accuracy.rate}）`);
console.log('[measure] 丰富性');
console.log(`  符号 ${symbolTotal}（项目内 ${symbolTotal - externalTotal} + 外部 ${externalTotal}）`);
for (const r of symbolByKind) console.log(`  ${r.kind}: ${r.c}`);
console.log(`  meta keys: ${Object.keys(meta).join(', ')}`);
console.log(`[measure] metrics.json -> ${jsonPath}`);
