import { DatabaseSync } from 'node:sqlite';
const L = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const T = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });

const ours = L.prepare("SELECT name FROM symbols WHERE kind='Function' AND file LIKE '%ar-internal.h' AND COALESCE(is_external,0)=0").all().map((r) => r.name);
const theirs = T.prepare("SELECT name FROM nodes WHERE kind='function' AND file_path='ar-internal.h'").all().map((r) => r.name);
const so = new Set(ours);
const st = new Set(theirs);
console.log('luoshu ar-internal.h 函数:', ours.length, ' codegraph:', theirs.length);
console.log('仅 luoshu:', [...so].filter((x) => !st.has(x)).join(', '));
console.log('仅 codegraph:', [...st].filter((x) => !so.has(x)).join(', '));

console.log('\n=== codegraph 指向 struct rxrpc_net 的 instantiates 边来源（前 10） ===');
for (const e of T.prepare("SELECT source, line FROM edges WHERE target=(SELECT id FROM nodes WHERE name='rxrpc_net' AND kind='struct') AND kind='instantiates' LIMIT 10").all()) {
  const s = T.prepare('SELECT name, file_path FROM nodes WHERE id=?').get(e.source);
  console.log('  ', s?.name, s?.file_path, 'line', e.line);
}
console.log('\n=== 这些来源函数是否在 luoshu 里调用了 rxrpc_net（对照） ===');
const rnet = L.prepare("SELECT usr FROM symbols WHERE name='rxrpc_net' AND kind='Function'").get();
const callers = L.prepare('SELECT caller_usr FROM call_edges WHERE callee_usr=?').all(rnet.usr);
const names = new Set(callers.map((c) => L.prepare('SELECT name,file FROM symbols WHERE usr=?').get(c.caller_usr)).filter(Boolean).map((s) => s.name));
console.log('luoshu 中 rxrpc_net 的调用者数:', names.size, '样例:', [...names].slice(0, 8).join(', '));

L.close();
T.close();
