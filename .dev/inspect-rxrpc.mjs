// 直查 rxrpc 图谱，检查 rxrpc_writable 全字段与相关边
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });

const sym = db.prepare(`SELECT * FROM symbols WHERE name = ?`).get('rxrpc_writable');
console.log('=== symbols: rxrpc_writable 全字段 ===');
console.log(JSON.stringify(sym, null, 2));

console.log('\n=== call_edges: 以 rxrpc_writable 为 callee 的边（调用者）===');
for (const e of db.prepare(`SELECT caller_usr, callee_usr, kind, file, line, col FROM call_edges WHERE callee_usr = ?`).all(sym.usr)) {
  const caller = db.prepare(`SELECT name, qualified_name, file, line FROM symbols WHERE usr = ?`).get(e.caller_usr);
  console.log(JSON.stringify({ ...e, caller: caller ?? null }));
}

console.log('\n=== call_edges: 以 rxrpc_writable 为 caller 的边（被调用者）===');
for (const e of db.prepare(`SELECT caller_usr, callee_usr, kind, file, line FROM call_edges WHERE caller_usr = ?`).all(sym.usr)) {
  console.log(JSON.stringify(e));
}

console.log('\n=== 全部名字含 rxrpc_writable / refcount_read 的符号 ===');
for (const r of db.prepare(`SELECT name, kind, file, line, linkage, is_definition, mangled_name FROM symbols WHERE name LIKE '%rxrpc_writable%' OR name LIKE '%refcount_read%'`).all()) {
  console.log(JSON.stringify(r));
}

db.close();
