#!/bin/bash
EX=/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract
echo "=== exact flags (as buildHeaderCommand would produce) ==="
$EX --project-root /tmp/inl-a /tmp/inl-a/inc/core.inl -- -fno-color-diagnostics -I /tmp/inl-a -I /tmp/inl-a/include -I /tmp/inl-a/inc -I /tmp/inl-a/src -x c++-header -std c++17 2>&1 | head -c 600
echo
echo "=== without -I ==="
$EX --project-root /tmp/inl-a /tmp/inl-a/inc/core.inl -- -x c++-header 2>&1 | head -c 300
echo
echo "=== with -std only ==="
$EX --project-root /tmp/inl-a /tmp/inl-a/inc/core.inl -- -x c++-header -std c++17 2>&1 | head -c 300
echo
echo "=== TU status in db ==="
node --disable-warning=ExperimentalWarning -e '
const { DatabaseSync } = require("node:sqlite");
const T = new DatabaseSync("/tmp/inl-a/.luoshu/default.graph.db", { readOnly: true });
console.log(T.prepare("SELECT file, status, note FROM translation_units").all());
T.close();'
