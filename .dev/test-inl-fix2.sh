#!/bin/bash
set -u
CLI=/mnt/d/code-space/luoshu-code-ds
cd "$CLI" || exit 1
run() { pnpm exec tsx packages/cli/src/main.ts "$@" 2>&1 | grep -v Experimental | grep -v trace-warnings; }

# 纯 C 头文件项目（无 .c）
rm -rf /tmp/inl-c && mkdir -p /tmp/inl-c/inc
cat > /tmp/inl-c/inc/cutil.h <<'EOF'
#pragma once
struct CPoint { int x; int y; };
static inline int c_add(int a, int b) { return a + b; }
EOF

echo "===== C header-only project ====="
run index /tmp/inl-c
run symbols /tmp/inl-c --limit 10

echo "===== B with --headers (has .c + .inl) ====="
rm -rf /tmp/inl-b/.luoshu
run index /tmp/inl-b --headers
run symbols /tmp/inl-b --limit 10

echo "===== demo regression ====="
run index "$CLI/examples/demo"
run stats "$CLI/examples/demo" | tail -8
