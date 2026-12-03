#!/bin/bash
node --disable-warning=ExperimentalWarning - <<'EOF'
const { DatabaseSync } = require('node:sqlite');
const T = new DatabaseSync('/tmp/inl-f/.luoshu/default.graph.db', { readOnly: true });
for (const r of T.prepare('SELECT file, flags FROM translation_units').all()) {
  console.log(r.file, '=>', r.flags);
}
T.close();
EOF
