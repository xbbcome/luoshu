import { DatabaseSync } from 'node:sqlite';

const OURS = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const THEIRS = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });
const base = (p) => String(p).split(/[\\/]/).pop();
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

console.log('ours symbols columns:', Object.keys(OURS.prepare('SELECT * FROM symbols LIMIT 1').get() ?? {}).join(', '));

// ===== function sets =====
const oursFns = OURS.prepare(
  "SELECT usr, name, qualified_name, file, line, is_external FROM symbols WHERE kind IN ('Function','Method','Constructor','Destructor')",
).all();
const theirFns = THEIRS.prepare("SELECT id, name, qualified_name, file_path, start_line FROM nodes WHERE kind = 'function'").all();

const oursProj = oursFns.filter((f) => !f.is_external);
console.log(`\n=== 函数数 ===`);
console.log(`luoshu 项目内函数类: ${oursProj.length}`);
console.log(`codegraph function 节点: ${theirFns.length}`);

const ourKey = new Map();
for (const f of oursProj) ourKey.set(`${f.name}@${base(f.file)}`, f);
const theirKey = new Map();
for (const f of theirFns) theirKey.set(`${f.name}@${base(f.file_path)}`, f);

const onlyOurs = [...ourKey.keys()].filter((k) => !theirKey.has(k));
const onlyTheirs = [...theirKey.keys()].filter((k) => !ourKey.has(k));
console.log(`两边同名同文件匹配: ${[...ourKey.keys()].filter((k) => theirKey.has(k)).length}`);
console.log(`仅 luoshu 有: ${onlyOurs.length}`);
console.log(onlyOurs.slice(0, 25).join(', '));
console.log(`仅 codegraph 有: ${onlyTheirs.length}`);
console.log(onlyTheirs.slice(0, 25).join(', '));

// line mismatches for matched
let lineMismatch = 0;
for (const [k, a] of ourKey) {
  const b = theirKey.get(k);
  if (b && a.line !== b.start_line) lineMismatch++;
}
console.log(`匹配项中行号不一致: ${lineMismatch}`);

// ===== per-file function counts =====
console.log('\n=== 按文件函数数 (luoshu vs codegraph) ===');
const files = new Set([...ourKey.values()].map((f) => base(f.file)).concat(theirFns.map((f) => base(f.file_path))));
const rows = [];
for (const f of files) {
  const a = [...ourKey.values()].filter((x) => base(x.file) === f).length;
  const b = theirFns.filter((x) => base(x.file_path) === f).length;
  rows.push([f, a, b]);
}
rows.sort((x, y) => (x[1] - y[1]) || x[0].localeCompare(y[0]));
for (const [f, a, b] of rows) if (a !== b) console.log(`${f.padEnd(22)} luoshu=${String(a).padStart(3)} codegraph=${String(b).padStart(3)}`);

// ===== call edges =====
const ourSym = new Map();
for (const s of OURS.prepare('SELECT usr, name, file, is_external FROM symbols').all()) ourSym.set(s.usr, s);
const ourEdges = [];
for (const e of OURS.prepare('SELECT caller_usr, callee_usr, kind, file, line FROM call_edges').all()) {
  const c = ourSym.get(e.caller_usr);
  const t = ourSym.get(e.callee_usr);
  if (!c || !t) continue;
  ourEdges.push({ kind: e.kind, caller: c, callee: t, line: e.line, file: base(e.file) });
}
const ourIntra = ourEdges.filter((e) => !e.caller.is_external && !e.callee.is_external);
const ourWithExt = ourEdges.filter((e) => !e.caller.is_external);

const theirNodes = new Map();
for (const n of THEIRS.prepare('SELECT id, name, file_path, kind FROM nodes').all()) theirNodes.set(n.id, n);
const theirEdges = [];
for (const e of THEIRS.prepare("SELECT source, target, kind, line FROM edges WHERE kind = 'calls'").all()) {
  const s = theirNodes.get(e.source);
  const t = theirNodes.get(e.target);
  if (!s || !t) continue;
  theirEdges.push({ caller: s, callee: t, line: e.line, file: base(s.file_path) });
}

console.log(`\n=== 调用边总数 ===`);
console.log(`luoshu 全部 call_edges: ${OURS.prepare('SELECT COUNT(*) AS n FROM call_edges').get().n}`);
console.log(`luoshu 项目函数互相调用（两端均项目内）: ${ourIntra.length}`);
console.log(`luoshu 项目函数出边（含外部）: ${ourWithExt.length}`);
console.log(`codegraph calls 边: ${theirEdges.length}`);

// ===== per-function callee comparison =====
const keyOf = (n) => `${n.name}@${base(n.file_path ?? '')}`;
const theirByCaller = new Map();
for (const e of theirEdges) {
  const k = keyOf(e.caller);
  if (!theirByCaller.has(k)) theirByCaller.set(k, []);
  theirByCaller.get(k).push(e);
}
const ourByCaller = new Map();
for (const e of ourIntra) {
  const k = `${e.caller.name}@${base(e.caller.file)}`;
  if (!ourByCaller.has(k)) ourByCaller.set(k, []);
  ourByCaller.get(k).push(e);
}
const ourByCallerAll = new Map();
for (const e of ourWithExt) {
  const k = `${e.caller.name}@${base(e.caller.file)}`;
  if (!ourByCallerAll.has(k)) ourByCallerAll.set(k, []);
  ourByCallerAll.get(k).push(e);
}

const samples = [
  'rxrpc_writable', 'rxrpc_write_space', 'rxrpc_poll', 'af_rxrpc_init',
  'rxrpc_connect', 'rxrpc_do_sendmsg', 'rxrpc_sendmsg', 'rxrpc_send_data',
  'rxrpc_send_abort_packet', 'rxrpc_release_call',
];
console.log('\n=== 抽样函数 callees 对比（项目内仅 vs 含外部） ===');
for (const name of samples) {
  const oc = ourByCaller.get(name) ?? [];
  const ocAll = ourByCallerAll.get(name) ?? [];
  const tc = theirByCaller.get(name) ?? [];
  const ourIntraNames = [...new Set(oc.map((e) => e.callee.name))].sort();
  const ourAllNames = [...new Set(ocAll.map((e) => (e.callee.is_external ? e.callee.name + '[外部]' : e.callee.name)))].sort();
  const theirNames = [...new Set(tc.map((e) => e.callee.name))].sort();
  console.log(`\n-- ${name}: luoshu项目内 ${ourIntraNames.length} / luoshu含外部 ${ourAllNames.length} / codegraph ${theirNames.length}`);
  console.log(`   luoshu(含外部): ${ourAllNames.join(', ') || '(无)'}`);
  console.log(`   codegraph    : ${theirNames.join(', ') || '(无)'}`);
  const onlyCG = theirNames.filter((n) => !ourAllNames.includes(n) && !ourAllNames.includes(n + '[外部]'));
  const onlyLS = ourAllNames.filter((n) => !theirNames.includes(n.replace('[外部]', '')));
  if (onlyCG.length) console.log(`   仅 codegraph: ${onlyCG.join(', ')}`);
  if (onlyLS.length) console.log(`   仅 luoshu:   ${onlyLS.join(', ')}`);
}

// ===== caller comparison for rxrpc_writable =====
console.log('\n=== rxrpc_writable callers ===');
const rwOurs = OURS.prepare("SELECT usr, name, file FROM symbols WHERE name = 'rxrpc_writable'").all();
const theirRw = THEIRS.prepare("SELECT id, name FROM nodes WHERE name = 'rxrpc_writable'").all();
for (const n of rwOurs) {
  const ins = OURS.prepare('SELECT caller_usr, line FROM call_edges WHERE callee_usr = ?').all(n.usr);
  console.log('luoshu:', ins.map((e) => `${ourSym.get(e.caller_usr)?.name}@${base(ourSym.get(e.caller_usr)?.file ?? '')}:${e.line}`).join(', ') || '(无)');
}
for (const n of theirRw) {
  const ins = THEIRS.prepare("SELECT source, line FROM edges WHERE target = ? AND kind = 'calls'").all(n.id);
  console.log('codegraph:', ins.map((e) => `${theirNodes.get(e.source)?.name}@${base(theirNodes.get(e.source)?.file_path ?? '')}:${e.line}`).join(', ') || '(无)');
}

// ===== variable / struct / enum counts =====
console.log('\n=== 非函数符号对比 ===');
const ourVar = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Variable' AND is_external = 0").get().n;
const ourField = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Field'").get().n;
const ourStruct = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Struct'").get().n;
const ourUnion = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Union'").get().n;
const ourEnum = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Enum'").get().n;
const ourEnumConst = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'EnumConstant'").get().n;
const ourTypedef = OURS.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind = 'Typedef'").get().n;
const theirVar = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'variable'").get().n;
const theirStruct = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'struct'").get().n;
const theirUnion = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'union'").get().n;
const theirEnum = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'enum'").get().n;
const theirEnumMember = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'enum_member'").get().n;
const theirTypedef = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'type_alias'").get().n;
const theirConst = THEIRS.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'constant'").get().n;
console.log(`变量: luoshu=${ourVar} codegraph(variable)=${theirVar} codegraph(constant)=${theirConst}`);
console.log(`struct: luoshu=${ourStruct} codegraph=${theirStruct}`);
console.log(`union: luoshu=${ourUnion} codegraph=${theirUnion}`);
console.log(`enum: luoshu=${ourEnum} codegraph=${theirEnum}`);
console.log(`枚举常量: luoshu=${ourEnumConst} codegraph=${theirEnumMember}`);
console.log(`typedef: luoshu=${ourTypedef} codegraph=${theirTypedef}`);
console.log(`字段: luoshu=${ourField} codegraph=(无独立节点? object_members=${THEIRS.prepare('SELECT COUNT(*) AS n FROM object_members').get().n})`);

OURS.close();
THEIRS.close();
