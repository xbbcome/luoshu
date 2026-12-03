#!/bin/bash
set -u
CLI=/mnt/d/code-space/luoshu-code-ds
cd "$CLI" || exit 1
run() { pnpm exec tsx packages/cli/src/main.ts "$@" 2>&1 | grep -v Experimental | grep -v trace-warnings; }

# 纯 .inl 项目，但内容是 C++（模板）→ 主语言 C 解析失败，应自动重试 C++
rm -rf /tmp/inl-f && mkdir -p /tmp/inl-f/inc
cat > /tmp/inl-f/inc/tpl.inl <<'EOF'
template <typename T> static inline T tmax(T a, T b) { return a > b ? a : b; }
struct Q { int v; };
EOF
echo "===== C++ content in .inl-only project (retry path) ====="
run index /tmp/inl-f
run symbols /tmp/inl-f --limit 10
