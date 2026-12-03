#!/bin/bash
# 构造两个 .inl 测试项目
set -e
rm -rf /tmp/inl-a /tmp/inl-b
mkdir -p /tmp/inl-a/inc /tmp/inl-b/inc

# 场景 A：纯头文件/.inl 库（无任何 .c）
cat > /tmp/inl-a/inc/core.inl <<'EOF'
static inline int inl_add(int a, int b) { return a + b; }

struct Point { int x; int y; };

static int inl_twice(int v) { return v * 2; }
EOF
cat > /tmp/inl-a/inc/core.h <<'EOF'
#pragma once
#include "core.inl"
EOF

# 场景 B：.c 通过 .h 包含 .inl
cat > /tmp/inl-b/inc/core.inl <<'EOF'
static inline int inl_add(int a, int b) { return a + b; }
EOF
cat > /tmp/inl-b/inc/core.h <<'EOF'
#pragma once
#include "core.inl"
EOF
cat > /tmp/inl-b/main.c <<'EOF'
#include "core.h"
int main(void) { return inl_add(1, 2); }
EOF
echo "test projects ready"
