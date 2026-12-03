// 对比：某函数在 DB 里的原始出边 vs 查询可见出边（悬空边被静默丢弃）
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });

const fns = process.argv.slice(2);
if (fns.length === 0) fns.push('rxrpc_writable', 'rxrpc_connect', 'rxrpc_sendmsg');

for (const name of fns) {
  const syms = db.prepare(`SELECT usr FROM symbols WHERE name = ?`).all(name);
  if (syms.length === 0) { console.log(`[${name}] 符号不存在`); continue; }
  console.log(`\n===== ${name}（${syms.length} 个同名符号）=====`);
  for (const s of syms) {
    const rows = db.prepare(`
      SELECT e.callee_usr, e.kind, e.line,
        (SELECT s2.name FROM symbols s2 WHERE s2.usr = e.callee_usr) AS callee_name
      FROM call_edges e WHERE e.caller_usr = ? ORDER BY e.line
    `).all(s.usr);
    const visible = rows.filter((r) => r.callee_name !== null);
    const dangling = rows.filter((r) => r.callee_name === null);
    console.log(`  usr=${s.usr}`);
    console.log(`  原始出边 ${rows.length} 条；可见（callee 在 symbols）${visible.length} 条；悬空 ${dangling.length} 条`);
    console.log(`  可见目标: ${visible.map((r) => r.callee_name).join(', ') || '(无)'}`);
    if (dangling.length) {
      console.log(`  悬空目标(前10): ${dangling.slice(0, 10).map((r) => r.callee_usr).join(', ')}`);
    }
  }
}
db.close();
