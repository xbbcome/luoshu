import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });

console.log('=== project_metadata ===');
for (const r of db.prepare('SELECT key, value FROM project_metadata').all()) {
  console.log(r.key, '=', String(r.value).slice(0, 300));
}

console.log('\n=== files ===');
const files = db.prepare('SELECT * FROM files').all();
console.log('file count:', files.length);
for (const f of files) console.log(f.language, f.path, 'nodes=', f.node_count, f.errors ? `ERR:${f.errors}` : '');

console.log('\n=== nodes by kind ===');
for (const r of db.prepare('SELECT kind, COUNT(*) AS n FROM nodes GROUP BY kind ORDER BY n DESC').all()) {
  console.log(r.kind, r.n);
}

console.log('\n=== nodes by language ===');
for (const r of db.prepare('SELECT language, COUNT(*) AS n FROM nodes GROUP BY language').all()) {
  console.log(r.language, r.n);
}

console.log('\n=== edges by kind ===');
for (const r of db.prepare('SELECT kind, COUNT(*) AS n FROM edges GROUP BY kind ORDER BY n DESC').all()) {
  console.log(r.kind, r.n);
}

console.log('\n=== unresolved_refs ===');
for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM unresolved_refs GROUP BY status').all()) {
  console.log(r.status, r.n);
}

console.log('\n=== rxrpc_writable nodes ===');
for (const r of db.prepare("SELECT * FROM nodes WHERE name = 'rxrpc_writable' OR qualified_name LIKE '%rxrpc_writable%'").all()) {
  console.log(JSON.stringify(r));
}

console.log('\n=== edges from rxrpc_writable ===');
const rw = db.prepare("SELECT * FROM nodes WHERE name = 'rxrpc_writable'").all();
for (const n of rw) {
  const outs = db.prepare('SELECT source, target, kind, line, col, metadata, provenance FROM edges WHERE source = ?').all(n.id);
  for (const e of outs) {
    const t = db.prepare('SELECT id, kind, name, qualified_name, file_path, start_line FROM nodes WHERE id = ?').get(e.target);
    console.log(`${n.qualified_name} -[${e.kind} @${e.line}:${e.col}]-> ${t ? t.qualified_name : '(MISSING)'} ${t ? t.file_path + ':' + t.start_line : ''} | ${e.metadata ?? ''}`);
  }
  const ins = db.prepare('SELECT source, target, kind, line FROM edges WHERE target = ?').all(n.id);
  console.log('-- callers:');
  for (const e of ins) {
    const s = db.prepare('SELECT id, qualified_name, file_path, start_line FROM nodes WHERE id = ?').get(e.source);
    console.log(`  ${s ? s.qualified_name : '(MISSING)'} ${s ? s.file_path + ':' + s.start_line : ''} -[${e.kind} @${e.line}]-> rxrpc_writable`);
  }
}

db.close();
