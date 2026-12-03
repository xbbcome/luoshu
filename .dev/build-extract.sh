#!/bin/bash
# 构建 luoshu-extract：libclang 前端抽取器
set -e
SRC=/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract.c
OUT=/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract
gcc -O2 -I/usr/lib/llvm-18/include \
    "$SRC" \
    -L/usr/lib/llvm-18/lib \
    -lclang-18 \
    -Wl,-rpath,/usr/lib/llvm-18/lib \
    -o "$OUT"
echo "built: $OUT"
"$OUT" --version
