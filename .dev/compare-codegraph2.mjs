import { DatabaseSync } from 'node:sqlite';

const OURS = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const THEIRS = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });
const base = (p) => String(p).split(/[\\/]/).pop();
const CO = (c) => `COALESCE(${c},0)`;

// ---- 函数集合（按 name+文件）----
const ourFns = OURS.prepare(
  "SELECT usr,name,file,line FROM symbols WHERE kind IN ('Function','Method','Constructor','Destructor') AND COALESCE(is_external,0)=0",
).all();
const theirFns = THEIRS.prepare("SELECT id,name,file_path,start_line,qualified_name FROM nodes WHERE kind='function'").all();
const ourByKey = new Map(ourFns.map((f) => [`${f.name}@${base(f.file)}`, f]));
const theirByKey = new Map(theirFns.map((f) => [`${f.name}@${base(f.file_path)}`, f]));

console.log('=== 函数集合 ===');
console.log(`luoshu=${ourFns.length}  codegraph=${theirFns.length}  匹配=${[...ourByKey.keys()].filter((k) => theirByKey.has(k)).length}`);
const ourNames = new Set(ourFns.map((f) => f.name));
const theirNames = new Set(theirFns.map((f) => f.name));
console.log('仅 luoshu（按名）:', [...ourNames].filter((n) => !theirNames.has(n)).join(', ') || '(无)');
console.log('仅 codegraph（按名）:', [...theirNames].filter((n) => !ourNames.has(n)).join(', ') || '(无)');

// ---- 按文件函数数差异 ----
const files = new Set([...ourFns.map((f) => base(f.file)), ...theirFns.map((f) => base(f.file_path))]);
const diffs = [];
for (const f of files) {
  const a = ourFns.filter((x) => base(x.file) === f).length;
  const b = theirFns.filter((x) => base(x.file_path) === f).length;
  if (a !== b) diffs.push([f, a, b]);
}
console.log('\n=== 按文件函数数差异 ===');
for (const [f, a, b] of diffs) console.log(`${f.padEnd(24)} luoshu=${a} codegraph=${b}`);

// ---- 非函数符号 ----
console.log('\n=== 非函数符号 ===');
const q = (db, sql) => db.prepare(sql).get().n;
console.log(`变量: luoshu=${q(OURS, `SELECT COUNT(*) AS n FROM symbols WHERE kind='Variable' AND ${CO('is_external')}=0`)} codegraph variable=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='variable'")} + constant=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='constant'")}`);
console.log(`struct: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='Struct'")} codegraph=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='struct'")}`);
console.log(`union: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='Union'")} codegraph=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='union'")}`);
console.log(`enum: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='Enum'")} codegraph=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='enum'")}`);
console.log(`枚举常量: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='EnumConstant'")} codegraph=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='enum_member'")}`);
console.log(`typedef: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='Typedef'")} codegraph=${q(THEIRS, "SELECT COUNT(*) AS n FROM nodes WHERE kind='type_alias'")}`);
console.log(`字段: luoshu=${q(OURS, "SELECT COUNT(*) AS n FROM symbols WHERE kind='Field'")} codegraph=object_members=${q(THEIRS, 'SELECT COUNT(*) AS n FROM object_members')}`);

// ---- 调用边 ----
const ourSym = new Map();
for (const s of OURS.prepare('SELECT usr,name,file,is_external FROM symbols').all()) ourSym.set(s.usr, s);
const ourPairs = new Set();
const ourPairsWithExt = new Set();
const ourByName = new Map();
for (const e of OURS.prepare('SELECT caller_usr,callee_usr,kind,line FROM call_edges').all()) {
  const c = ourSym.get(e.caller_usr);
  const t = ourSym.get(e.callee_usr);
  if (!c || !t) continue;
  const ck = `${c.name}@${base(c.file)}`;
  if (!c.is_external && !t.is_external) ourPairs.add(`${ck}->${t.name}@${base(t.file)}`);
  if (!c.is_external) {
    ourPairsWithExt.add(`${ck}->${t.name}`);
    if (!ourByName.has(c.name)) ourByName.set(c.name, new Set());
    ourByName.get(c.name).add(t.is_external ? `${t.name}[外部]` : t.name);
  }
}
const theirNodes = new Map();
for (const n of THEIRS.prepare('SELECT id,name,file_path,kind FROM nodes').all()) theirNodes.set(n.id, n);
const theirPairs = new Set();
const theirByName = new Map();
for (const e of THEIRS.prepare("SELECT source,target,line FROM edges WHERE kind='calls'").all()) {
  const s = theirNodes.get(e.source);
  const t = theirNodes.get(e.target);
  if (!s || !t) continue;
  const ck = `${s.name}@${base(s.file_path)}`;
  theirPairs.add(`${ck}->${t.name}@${base(t.file_path)}`);
  if (!theirByName.has(s.name)) theirByName.set(s.name, new Set());
  theirByName.get(s.name).add(t.name);
}
console.log('\n=== 调用边 ===');
console.log(`luoshu 全部边=${q(OURS, 'SELECT COUNT(*) AS n FROM call_edges')}  项目内互调(去重 pair)=${ourPairs.size}  含外部(去重 pair)=${ourPairsWithExt.size}`);
console.log(`codegraph calls 边=${q(THEIRS, "SELECT COUNT(*) AS n FROM edges WHERE kind='calls'")}  去重 pair=${theirPairs.size}`);
const onlyOursP = [...ourPairs].filter((k) => !theirPairs.has(k));
const onlyTheirP = [...theirPairs].filter((k) => !ourPairs.has(k));
console.log(`项目内 pair 仅 luoshu: ${onlyOursP.length}；仅 codegraph: ${onlyTheirP.length}；交集: ${ourPairs.size - onlyOursP.length}`);
console.log('仅 luoshu 样例:', onlyOursP.slice(0, 10).join(' | '));
console.log('仅 codegraph 样例:', onlyTheirP.slice(0, 10).join(' | '));

// ---- 抽样函数 callees ----
console.log('\n=== 抽样函数 callees（luoshu 含外部 vs codegraph） ===');
const samples = ['rxrpc_writable', 'af_rxrpc_init', 'rxrpc_connect', 'rxrpc_do_sendmsg', 'rxrpc_sendmsg', 'rxrpc_send_data', 'rxrpc_poll', 'rxrpc_write_space', 'rxrpc_lookup_local', 'rxrpc_queue_packet'];
for (const name of samples) {
  const a = [...(ourByName.get(name) ?? [])].sort();
  const b = [...(theirByName.get(name) ?? [])].sort();
  console.log(`\n-- ${name}: luoshu=${a.length} codegraph=${b.length}`);
  console.log(`   luoshu: ${a.join(', ') || '(无)'}`);
  console.log(`   codegraph: ${b.join(', ') || '(无)'}`);
  const onlyCG = b.filter((x) => !a.includes(x) && !a.includes(x + '[外部]'));
  const onlyLS = a.filter((x) => !b.includes(x.replace('[外部]', '')));
  if (onlyCG.length) console.log(`   仅 codegraph: ${onlyCG.join(', ')}`);
  if (onlyLS.length) console.log(`   仅 luoshu: ${onlyLS.join(', ')}`);
}

// ---- rxrpc_writable callers ----
console.log('\n=== rxrpc_writable callers ===');
const rwOurs = OURS.prepare("SELECT usr FROM symbols WHERE name='rxrpc_writable'").all();
const theirRw = THEIRS.prepare("SELECT id FROM nodes WHERE name='rxrpc_writable'").all();
for (const n of rwOurs) {
  const ins = OURS.prepare('SELECT caller_usr,line FROM call_edges WHERE callee_usr=?').all(n.usr);
  console.log('luoshu:', ins.map((e) => `${ourSym.get(e.caller_usr)?.name}:${e.line}`).join(', ') || '(无)');
}
for (const n of theirRw) {
  const ins = THEIRS.prepare("SELECT source,line FROM edges WHERE target=? AND kind='calls'").all(n.id);
  console.log('codegraph:', ins.map((e) => `${theirNodes.get(e.source)?.name}:${e.line}`).join(', ') || '(无)');
}

OURS.close();
THEIRS.close();
