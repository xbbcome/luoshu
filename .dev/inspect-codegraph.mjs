import { DatabaseSync } from 'node:sqlite';

const path = '/mnt/d/code-space/rxrpc/.codegraph/codegraph.db';
const db = new DatabaseSync(path, { readOnly: true });
const tables = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all();
console.log('=== tables ===');
for (const t of tables) console.log(t.type, t.name);
console.log('\n=== schema ===');
const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
for (const d of ddl) console.log(d.sql, '\n');
console.log('=== row counts ===');
for (const t of tables.filter((x) => x.type === 'table')) {
  try {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get();
    console.log(t.name, n.n);
  } catch (e) {
    console.log(t.name, 'ERR', String(e).slice(0, 80));
  }
}
db.close();
