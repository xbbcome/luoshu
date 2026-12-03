#!/bin/bash
set -e
D=/mnt/d/code-space/luoshu-offline/inl-test
rm -rf "$D"
mkdir -p "$D/inc"
cat > "$D/inc/math.inl" <<'EOF'
static inline int inl_add(int a, int b) { return a + b; }
static inline int inl_mul(int a, int b) { return a * b; }
struct Vec2 { int x; int y; };
EOF
cat > "$D/inc/math.h" <<'EOF'
#pragma once
#include "math.inl"
EOF
echo "created:"
find "$D" -type f | sort
cat "$D/inc/math.h"
