import { DatabaseSync } from 'node:sqlite';

const OURS = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const THEIRS = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });
const base = (p) => String(p).split(/[\\/]/).pop();

// 1) struct/union 定义 vs 声明
console.log('=== luoshu struct/union 定义状态 ===');
for (const r of OURS.prepare("SELECT kind, COALESCE(is_definition,0) AS d, COUNT(*) AS n FROM symbols WHERE kind IN ('Struct','Union') GROUP BY kind, d").all()) {
  console.log(r.kind, 'is_definition=', r.d, 'n=', r.n);
}
console.log('\n=== codegraph struct/union 按文件 ===');
for (const r of THEIRS.prepare("SELECT kind, file_path, COUNT(*) AS n FROM nodes WHERE kind IN ('struct','union') GROUP BY kind, file_path ORDER BY n DESC LIMIT 15").all()) {
  console.log(r.kind, r.file_path, r.n);
}
console.log('\n=== luoshu struct/union 按文件 top ===');
for (const r of OURS.prepare("SELECT kind, file, COUNT(*) AS n FROM symbols WHERE kind IN ('Struct','Union') GROUP BY kind, file ORDER BY n DESC LIMIT 15").all()) {
  console.log(r.kind, base(r.file), r.n);
}

// 2) 名称差异样例
const ourNames = new Set(OURS.prepare("SELECT name FROM symbols WHERE kind IN ('Struct','Union')").all().map((r) => r.name));
const theirNames = new Set(THEIRS.prepare("SELECT name FROM nodes WHERE kind IN ('struct','union')").all().map((r) => r.name));
console.log('\n仅 luoshu struct/union 名称数:', [...ourNames].filter((n) => !theirNames.has(n)).length);
console.log('样例:', [...ourNames].filter((n) => !theirNames.has(n)).slice(0, 20).join(', '));
console.log('仅 codegraph 名称数:', [...theirNames].filter((n) => !ourNames.has(n)).length);
console.log('样例:', [...theirNames].filter((n) => !ourNames.has(n)).slice(0, 20).join(', '));

// 3) only-codegraph pair 全量特征
const ourSym = new Map();
for (const s of OURS.prepare('SELECT usr,name,file,is_external FROM symbols').all()) ourSym.set(s.usr, s);
const ourPairs = new Set();
for (const e of OURS.prepare('SELECT caller_usr,callee_usr FROM call_edges').all()) {
  const c = ourSym.get(e.caller_usr);
  const t = ourSym.get(e.callee_usr);
  if (!c || !t || c.is_external || t.is_external) continue;
  ourPairs.add(`${c.name}@${base(c.file)}->${t.name}@${base(t.file)}`);
}
const theirNodes = new Map();
for (const n of THEIRS.prepare('SELECT id,name,file_path FROM nodes').all()) theirNodes.set(n.id, n);
const theirPairs = new Set();
for (const e of THEIRS.prepare("SELECT source,target FROM edges WHERE kind='calls'").all()) {
  const s = theirNodes.get(e.source);
  const t = theirNodes.get(e.target);
  if (!s || !t) continue;
  theirPairs.add(`${s.name}@${base(s.file_path)}->${t.name}@${base(t.file_path)}`);
}
const onlyTheir = [...theirPairs].filter((k) => !ourPairs.has(k));
console.log('\n=== 仅 codegraph 的项目内 pair 全量（去重） ===');
for (const k of onlyTheir) console.log('  ', k);

const onlyOurs = [...ourPairs].filter((k) => !theirPairs.has(k));
console.log('\n=== 仅 luoshu 的项目内 pair 全量（去重） ===');
for (const k of onlyOurs) console.log('  ', k);

// 4) codegraph unresolved_refs 里 refcount_read / 顶层未解析名
console.log('\n=== codegraph unresolved_refs: refcount_read ===');
for (const r of THEIRS.prepare("SELECT reference_name, reference_kind, line, file_path, status, candidates FROM unresolved_refs WHERE reference_name LIKE '%refcount_read%'").all()) {
  console.log(JSON.stringify(r).slice(0, 300));
}
console.log('\n=== codegraph unresolved_refs 高频名 top20 ===');
for (const r of THEIRS.prepare("SELECT reference_name, COUNT(*) AS n FROM unresolved_refs GROUP BY reference_name ORDER BY n DESC LIMIT 20").all()) {
  console.log(r.n, r.reference_name);
}

// 5) __check_debug / rxrpc_net / rxrpc_kernel_data_consumed 在我们图谱中的字段
console.log('\n=== luoshu 侧 3 个独有函数字段 ===');
for (const r of OURS.prepare("SELECT name, kind, file, line, col, is_definition, linkage, type_text, storage_class, parent_usr, mangled_name FROM symbols WHERE name IN ('__check_debug','rxrpc_net','rxrpc_kernel_data_consumed')").all()) {
  console.log(JSON.stringify(r));
}

OURS.close();
THEIRS.close();
