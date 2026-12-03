#!/usr/bin/env node
/**
 * 卡20：rxrpc P1 全量验证取数脚本（只读 SQLite + 源码抽样）。
 *
 * 覆盖：C-03 def-use、C-04 points_to、C-05 宏常量/typedef/签名、C-06 entries、
 * C-07 三项度量（完整性/准确性/丰富性）、R-04a parse_failures、R-07 解析率/噪声率。
 *
 * 用法（WSL 内运行，node 可直接读 /mnt/d 与 /tmp 路径）：
 *   node scripts/bench/measure-p1-rxrpc.mjs --db /tmp/luoshu-p1-svf.db \
 *       --corpus /mnt/d/code-space/rxrpc [--sample 30] [--df-sample 100] [--out <json>]
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

function parseArgs(argv) {
  const out = {
    db: '/tmp/luoshu-p1-svf.db',
    corpus: '/mnt/d/code-space/rxrpc',
    sample: 30,
    dfSample: 100,
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') out.db = argv[++i];
    else if (a === '--corpus') out.corpus = argv[++i];
    else if (a === '--sample') out.sample = Number(argv[++i]);
    else if (a === '--df-sample') out.dfSample = Number(argv[++i]);
    else if (a === '--out') out.out = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const db = new DatabaseSync(args.db, { readOnly: true });
const all = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
const num = (sql, ...p) => one(sql, ...p)?.n ?? 0;

// 读源码行（支持 /mnt/d 与 D:\ 两种写法）
function readLine(file, line) {
  const candidates = [file];
  if (file.startsWith('/mnt/')) {
    const m = file.match(/^\/mnt\/([a-z])\/(.*)$/i);
    if (m) candidates.push(`${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`);
  }
  for (const p of candidates) {
    try {
      const lines = readFileSync(p, 'utf8').split(/\r?\n/);
      return lines[line - 1] ?? '';
    } catch {
      /* try next */
    }
  }
  return null;
}

const meta = Object.fromEntries(all('SELECT key, value FROM meta').map((r) => [r.key, r.value]));
const schemaVersion = Number(meta.schemaVersion ?? 1);
const tables = new Set(
  all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name),
);

const out = {
  db: args.db,
  corpus: args.corpus,
  schemaVersion,
  tables: [...tables].sort(),
  meta: {
    projectRoot: meta.projectRoot ?? null,
    generatedAt: meta.generatedAt ?? null,
    clangVersion: meta.clangVersion ?? null,
    svfVersion: meta.svfVersion ?? null,
  },
};

// ---- 完整性 ----
out.integrity = {
  translationUnits: num('SELECT COUNT(*) AS n FROM translation_units'),
  tuByStatus: Object.fromEntries(all('SELECT status, COUNT(*) AS n FROM translation_units GROUP BY status').map((r) => [r.status, r.n])),
  parseFailures: num("SELECT COUNT(*) AS n FROM translation_units WHERE status != 'ok'"),
  symbols: num('SELECT COUNT(*) AS n FROM symbols'),
  symbolsProject: num('SELECT COUNT(*) AS n FROM symbols WHERE is_external IS NOT 1'),
  symbolsExternal: num('SELECT COUNT(*) AS n FROM symbols WHERE is_external = 1'),
  callEdges: num('SELECT COUNT(*) AS n FROM call_edges'),
  callEdgesByKind: Object.fromEntries(all('SELECT kind, COUNT(*) AS n FROM call_edges GROUP BY kind').map((r) => [r.kind, r.n])),
  confidence: Object.fromEntries(all('SELECT confidence, COUNT(*) AS n FROM call_edges GROUP BY confidence').map((r) => [r.confidence, r.n])),
  danglingCaller: num('SELECT COUNT(*) AS n FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.caller_usr)'),
  danglingCallee: num('SELECT COUNT(*) AS n FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.callee_usr)'),
  unresolved: num('SELECT COUNT(*) AS n FROM unresolved_calls'),
  unresolvedByReason: Object.fromEntries(all('SELECT reason, COUNT(*) AS n FROM unresolved_calls GROUP BY reason').map((r) => [r.reason, r.n])),
  unresolvedEmptyCallee: num("SELECT COUNT(*) AS n FROM unresolved_calls WHERE callee_raw IS NULL OR callee_raw = ''"),
  missingCallSite: num("SELECT COUNT(*) AS n FROM call_edges WHERE file = '' OR file IS NULL"),
};

// ---- C-04 points_to ----
if (tables.has('points_to')) {
  out.c04 = {
    rows: num('SELECT COUNT(*) AS n FROM points_to'),
    emptySets: num("SELECT COUNT(*) AS n FROM points_to WHERE pts_json = '[]' OR pts_json IS NULL"),
    unresolved: num('SELECT COUNT(*) AS n FROM points_to WHERE unresolved = 1'),
    distinctEdges: num('SELECT COUNT(DISTINCT edge_id) AS n FROM points_to WHERE edge_id IS NOT NULL'),
    distinctCallers: num('SELECT COUNT(DISTINCT caller_usr) AS n FROM points_to WHERE caller_usr IS NOT NULL'),
    byContext: Object.fromEntries(all('SELECT context, COUNT(*) AS n FROM points_to GROUP BY context').map((r) => [r.context, r.n])),
    symbolPointsToSet: num('SELECT COUNT(*) AS n FROM symbols WHERE points_to_set IS NOT NULL'),
    symbolUnderlying: num('SELECT COUNT(*) AS n FROM symbols WHERE underlying_type IS NOT NULL'),
  };
  // 覆盖：有 points_to 记录的调用边 / 全部调用边（按 (caller_usr) 近似无法 join，改用 edge_id）
  out.c04.edgeCoverage = {
    rowsWithEdgeId: out.c04.distinctEdges,
    totalEdges: out.integrity.callEdges,
  };
}

// ---- C-05 宏常量 / typedef / 签名 ----
out.c05 = {
  macroSymbols: num("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Macro'"),
  macroFromMacro: num('SELECT COUNT(*) AS n FROM symbols WHERE from_macro IS NOT NULL'),
  typedefs: num("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Typedef'"),
  typedefChain: num('SELECT COUNT(*) AS n FROM symbols WHERE typedef_chain IS NOT NULL'),
  signatureInfo: num('SELECT COUNT(*) AS n FROM symbols WHERE signature_info IS NOT NULL'),
  templateArgs: num('SELECT COUNT(*) AS n FROM symbols WHERE template_args IS NOT NULL'),
  functionSymbols: num("SELECT COUNT(*) AS n FROM symbols WHERE kind IN ('Function','Method') AND is_external IS NOT 1"),
};

// ---- C-03 data_flows ----
if (tables.has('data_flows')) {
  out.c03 = {
    rows: num('SELECT COUNT(*) AS n FROM data_flows'),
    funcs: num('SELECT COUNT(DISTINCT func_usr) AS n FROM data_flows'),
    byKind: Object.fromEntries(all('SELECT kind, COUNT(*) AS n FROM data_flows GROUP BY kind ORDER BY n DESC').map((r) => [r.kind, r.n])),
    byStmt: Object.fromEntries(all('SELECT stmt_kind, COUNT(*) AS n FROM data_flows WHERE stmt_kind IS NOT NULL GROUP BY stmt_kind ORDER BY n DESC').map((r) => [r.stmt_kind, r.n])),
    kindCount: num('SELECT COUNT(DISTINCT kind) AS n FROM data_flows'),
    sample: [],
  };
  const rows = all(
    `SELECT func_usr, var_name, kind, file, line, col FROM data_flows
     WHERE var_name IS NOT NULL AND var_name != '' AND kind IN ('use','read','def','read-field','write-field','deref')
     ORDER BY rowid LIMIT ?`,
    args.dfSample,
  );
  let ok = 0;
  let checked = 0;
  for (const r of rows) {
    const line = readLine(r.file, r.line);
    if (line === null) continue;
    checked += 1;
    const hit = line.includes(r.var_name);
    if (hit) ok += 1;
    out.c03.sample.push({ file: r.file.replace(args.corpus, ''), line: r.line, kind: r.kind, var: r.var_name, hit });
  }
  out.c03.sampleChecked = checked;
  out.c03.sampleHits = ok;
  out.c03.sampleRate = checked > 0 ? Number((ok / checked).toFixed(4)) : null;
}

// ---- C-06 entry_points ----
if (tables.has('entry_points')) {
  out.c06 = {
    rows: num('SELECT COUNT(*) AS n FROM entry_points'),
    byKind: Object.fromEntries(all('SELECT kind, COUNT(*) AS n FROM entry_points GROUP BY kind').map((r) => [r.kind, r.n])),
    bySource: Object.fromEntries(all('SELECT source, COUNT(*) AS n FROM entry_points GROUP BY source').map((r) => [r.source, r.n])),
    hasRxrpcSendmsg: num("SELECT COUNT(*) AS n FROM entry_points WHERE name = 'rxrpc_sendmsg'"),
    sample: all('SELECT name, kind, source, confidence, file, line FROM entry_points ORDER BY func_usr LIMIT 12'),
  };
  // 入口符号是否存在于符号表（可校验性）
  out.c06.resolvable = num('SELECT COUNT(*) AS n FROM entry_points e WHERE EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.func_usr)');
  out.c06.externalEntryEdges = out.integrity.callEdgesByKind['external-entry'] ?? 0;
}

// ---- R-07 间接解析率 / 噪声率 ----
const indirectResolved = out.integrity.callEdgesByKind['indirect-svf'] ?? 0;
const indirectUnresolved = out.integrity.unresolvedByReason ? Object.entries(out.integrity.unresolvedByReason).filter(([k]) => k === 'svf-unmatched' || k === 'cross-tu-unavailable' || k === 'ptr-field' || k === 'ambiguous-name').reduce((s, [, n]) => s + n, 0) : 0;
out.r07 = {
  indirectResolved,
  unresolvedTotal: out.integrity.unresolved,
  resolveRate: indirectResolved + indirectUnresolved > 0 ? Number((indirectResolved / (indirectResolved + indirectUnresolved)).toFixed(4)) : null,
  noisePatterns: ['__SCT__', 'trace_', '__traceiter_', '__probestub_', 'perf_'],
};
if (indirectResolved > 0) {
  const n = num(
    `SELECT COUNT(*) AS n FROM call_edges e JOIN symbols s ON s.usr = e.callee_usr
     WHERE e.kind = 'indirect-svf' AND (s.name LIKE '__SCT__%' OR s.name LIKE 'trace_%' OR s.name LIKE '__traceiter_%' OR s.name LIKE '__probestub_%' OR s.name LIKE 'perf_%')`,
  );
  out.r07.noiseEdges = n;
  out.r07.noiseRate = Number((n / indirectResolved).toFixed(4));
}

// ---- C-07 准确性抽样（direct 边调用点源码） ----
const sampleRows = all('SELECT id, caller_usr, callee_usr, file, line FROM call_edges WHERE kind = \'direct\' AND file != \'\' ORDER BY id LIMIT ?', args.sample);
let accOk = 0;
let accChecked = 0;
const accSamples = [];
for (const e of sampleRows) {
  const callee = one('SELECT name, qualified_name FROM symbols WHERE usr = ?', e.callee_usr);
  if (!callee) continue;
  const line = readLine(e.file, e.line);
  if (line === null) continue;
  accChecked += 1;
  const hit = line.includes(callee.name);
  if (hit) accOk += 1;
  accSamples.push({ file: e.file.replace(args.corpus, ''), line: e.line, callee: callee.name, hit });
}
out.c07 = {
  accuracy: { checked: accChecked, hits: accOk, rate: accChecked > 0 ? Number((accOk / accChecked).toFixed(4)) : null, samples: accSamples },
  richness: {
    symbolKinds: Object.fromEntries(all("SELECT kind, COUNT(*) AS n FROM symbols WHERE is_external IS NOT 1 GROUP BY kind ORDER BY n DESC").map((r) => [r.kind, r.n])),
    dataCategories: {
      pointsTo: tables.has('points_to'),
      dataFlows: tables.has('data_flows'),
      entryPoints: tables.has('entry_points'),
      paramBindings: tables.has('param_bindings'),
      unresolvedCalls: tables.has('unresolved_calls'),
      confidence: true,
      schemaVersion,
    },
  },
};

db.close();

const json = JSON.stringify(out, null, 2);
if (args.out) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.out, json);
  process.stderr.write(`[measure-p1] wrote ${args.out}\n`);
} else {
  process.stdout.write(json + '\n');
}
process.stderr.write(
  `[measure-p1] tu=${out.integrity.translationUnits} edges=${out.integrity.callEdges} unresolved=${out.integrity.unresolved} pointsTo=${out.c04?.rows ?? 'n/a'} df=${out.c03?.rows ?? 'n/a'} entries=${out.c06?.rows ?? 'n/a'}\n`,
);
