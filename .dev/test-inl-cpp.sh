#!/bin/bash
set -u
CLI=/mnt/d/code-space/luoshu-code-ds
cd "$CLI" || exit 1
run() { pnpm exec tsx packages/cli/src/main.ts "$@" 2>&1 | grep -v Experimental | grep -v trace-warnings; }

# C++ 项目：.inl 被包含
rm -rf /tmp/inl-d && mkdir -p /tmp/inl-d/inc /tmp/inl-d/src
cat > /tmp/inl-d/inc/ops.inl <<'EOF'
template <typename T> static inline T tmax(T a, T b) { return a > b ? a : b; }
struct P2 { int x; int y; };
EOF
cat > /tmp/inl-d/inc/ops.h <<'EOF'
#pragma once
#include "ops.inl"
EOF
cat > /tmp/inl-d/src/main.cpp <<'EOF'
#include "ops.h"
int main() { P2 p{1, 2}; return tmax(p.x, p.y); }
EOF
echo "===== C++ project with .inl included ====="
run index /tmp/inl-d
run symbols /tmp/inl-d --limit 20

# 纯 C++ 头文件项目（无 cpp）
rm -rf /tmp/inl-e && mkdir -p /tmp/inl-e/inc
cat > /tmp/inl-e/inc/only.inl <<'EOF'
static inline int only_add(int a, int b) { return a + b; }
EOF
echo "===== C++ header-only (.inl only, no cpp) ====="
run index /tmp/inl-e
run symbols /tmp/inl-e --limit 10
