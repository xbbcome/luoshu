import { DatabaseSync } from 'node:sqlite';
const T = new DatabaseSync('/mnt/d/code-space/rxrpc/.codegraph/codegraph.db', { readOnly: true });
console.log('--- unresolved_refs sample (security ops) ---');
for (const r of T.prepare("SELECT reference_name, reference_kind, file_path, line, status, candidates FROM unresolved_refs WHERE reference_name IN ('alloc_txbuf','init','secure_packet','verify_response','free_call_crypto') LIMIT 12").all()) {
  console.log(JSON.stringify(r).slice(0, 280));
}
console.log('--- edges into none_init / none_alloc_txbuf ---');
for (const r of T.prepare("SELECT e.kind, e.line, s.name, s.file_path FROM edges e JOIN nodes s ON s.id = e.source WHERE e.target IN (SELECT id FROM nodes WHERE name IN ('none_init','none_alloc_txbuf')) LIMIT 12").all()) {
  console.log(JSON.stringify(r));
}
console.log('--- nodes security ops (name) ---');
console.log(T.prepare("SELECT name, file_path FROM nodes WHERE name LIKE 'none_%' OR name LIKE 'rxkad_%init%' LIMIT 12").all().map((r) => r.name + '@' + r.file_path).join(', '));
T.close();
