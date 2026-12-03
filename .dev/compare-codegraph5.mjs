import { DatabaseSync } from 'node:sqlite';
const L = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const T = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });

console.log('=== luoshu ar-internal.h 函数数 ===');
console.log(L.prepare("SELECT COUNT(*) AS n FROM symbols WHERE kind IN ('Function') AND file LIKE '%ar-internal.h' AND COALESCE(is_external,0)=0").get().n);
console.log('luoshu ar-internal.h 函数样例:', L.prepare("SELECT name FROM symbols WHERE kind='Function' AND file LIKE '%ar-internal.h' AND COALESCE(is_external,0)=0 ORDER BY line").all().map((r) => r.name).join(', ').slice(0, 600));

console.log('\n=== codegraph ar-internal.h 函数数 ===');
console.log(T.prepare("SELECT COUNT(*) AS n FROM nodes WHERE kind='function' AND file_path='ar-internal.h'").get().n);

console.log('\n=== codegraph rxrpc_skb 节点 ===');
console.log(T.prepare("SELECT COUNT(*) AS n FROM nodes WHERE name='rxrpc_skb'").get().n);

console.log('\n=== codegraph rxrpc_net(struct) 的入边 kind 分布 ===');
for (const r of T.prepare("SELECT kind, COUNT(*) AS n FROM edges WHERE target=(SELECT id FROM nodes WHERE name='rxrpc_net' AND kind='struct') GROUP BY kind").all()) {
  console.log(r.kind, r.n);
}
const callEdges = T.prepare("SELECT source, line FROM edges WHERE target=(SELECT id FROM nodes WHERE name='rxrpc_net' AND kind='struct') AND kind='calls'").all();
console.log('其中 calls 边:', callEdges.length);
for (const e of callEdges.slice(0, 5)) {
  const s = T.prepare('SELECT name, file_path FROM nodes WHERE id=?').get(e.source);
  console.log('  ', s?.name, s?.file_path, 'line', e.line);
}

console.log('\n=== codegraph rxrpc_net 相关 unresolved_refs ===');
console.log(T.prepare("SELECT COUNT(*) AS n FROM unresolved_refs WHERE reference_name='rxrpc_net'").get().n);
for (const r of T.prepare("SELECT reference_name, file_path, line, status FROM unresolved_refs WHERE reference_name='rxrpc_net' LIMIT 5").all()) console.log(JSON.stringify(r));

console.log('\n=== codegraph 总节点/边（对照） ===');
console.log('nodes:', T.prepare('SELECT COUNT(*) AS n FROM nodes').get().n, 'edges:', T.prepare('SELECT COUNT(*) AS n FROM edges').get().n);

L.close();
T.close();
