import { DatabaseSync } from 'node:sqlite';
const T = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });
console.log('=== codegraph nodes named rxrpc_net ===');
for (const r of T.prepare("SELECT id, kind, name, qualified_name, file_path, start_line FROM nodes WHERE name='rxrpc_net'").all()) console.log(JSON.stringify(r));
console.log('\n=== codegraph edges whose target id is one of those ===');
for (const r of T.prepare("SELECT id, kind, name FROM nodes WHERE name='rxrpc_net'").all()) {
  const ins = T.prepare('SELECT source, kind, line FROM edges WHERE target=?').all(r.id);
  console.log(`node ${r.id} (${r.kind}): ${ins.length} incoming edges`);
}
console.log('\n=== codegraph nodes named rxrpc_kernel_data_consumed / __check_debug ===');
for (const r of T.prepare("SELECT id,kind,name,file_path,start_line FROM nodes WHERE name IN ('rxrpc_kernel_data_consumed','__check_debug')").all()) console.log(JSON.stringify(r));
console.log('\n=== codegraph: 有多少 function 节点是 declaration-only（无 contains 父? 不适用） → 检查 ar-internal.h 里 static inline 函数是否入图 ===');
for (const r of T.prepare("SELECT name, start_line FROM nodes WHERE kind='function' AND file_path='ar-internal.h' ORDER BY start_line").all()) console.log(r.start_line, r.name);
T.close();
