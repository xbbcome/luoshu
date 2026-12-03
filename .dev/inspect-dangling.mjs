// 统计悬空边：callee_usr 不在 symbols 表中的调用边
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });

const total = db.prepare(`SELECT COUNT(*) AS n FROM call_edges`).get().n;
const dangling = db.prepare(`SELECT COUNT(*) AS n FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.callee_usr)`).get().n;
const danglingCaller = db.prepare(`SELECT COUNT(*) AS n FROM call_edges e WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.caller_usr)`).get().n;

console.log(`总调用边: ${total}`);
console.log(`callee 悬空（callee_usr 不在 symbols）: ${dangling}`);
console.log(`caller 悬空（caller_usr 不在 symbols）: ${danglingCaller}`);

console.log('\n=== 悬空边按 callee 文件分组 Top 15 ===');
for (const r of db.prepare(`
  SELECT
    CASE
      WHEN e.callee_usr LIKE '%include%' THEN 'include/...'
      WHEN e.callee_usr LIKE '%arch/%' THEN 'arch/...'
      ELSE 'other'
    END AS grp,
    COUNT(*) AS n
  FROM call_edges e
  WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.callee_usr)
  GROUP BY grp ORDER BY n DESC
`).all()) console.log(JSON.stringify(r));

console.log('\n=== 悬空边样例（前 20 个 callee_usr）===');
for (const r of db.prepare(`
  SELECT DISTINCT e.callee_usr
  FROM call_edges e
  WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.usr = e.callee_usr)
  LIMIT 20
`).all()) console.log('  ' + r.callee_usr);

db.close();
