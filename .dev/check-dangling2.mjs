import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/mnt/d/code-space/rxrpc/.luoshu/default.graph.db', { readOnly: true });
const rows = db.prepare('SELECT callee_usr, caller_usr FROM call_edges').all();
const syms = new Set(db.prepare('SELECT usr FROM symbols').all().map((r) => r.usr));
let dCallee = 0;
let dCaller = 0;
for (const r of rows) {
  if (!syms.has(r.callee_usr)) dCallee++;
  if (!syms.has(r.caller_usr)) dCaller++;
}
const ext = db.prepare('SELECT COUNT(*) AS n FROM symbols WHERE is_external = 1').get();
const kinds = db.prepare('SELECT kind, COUNT(*) AS n FROM call_edges GROUP BY kind').all();
console.log(
  JSON.stringify({ edges: rows.length, danglingCallee: dCallee, danglingCaller: dCaller, externalSymbols: ext.n, kinds }),
);
db.close();
