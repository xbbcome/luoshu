#!/bin/bash
echo "=== before regen ==="
ls -la /tmp/inl-a/inc 2>&1 | head -10
ls -la /tmp/inl-b 2>&1 | head -10
echo "=== regen ==="
bash /mnt/d/code-space/luoshu-code-ds/.dev/mk-inl-test.sh
echo "=== after regen ==="
ls -la /tmp/inl-a/inc /tmp/inl-b
echo "=== clang c++-header ==="
clang-18 -fsyntax-only -x c++-header /tmp/inl-a/inc/core.inl
echo "clang_rc=$?"
echo "=== extractor c++-header ==="
/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract --project-root /tmp/inl-a /tmp/inl-a/inc/core.inl -- -x c++-header
echo "extract_rc=$?"
