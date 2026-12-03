#!/bin/bash
EX=/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract
t() {
  echo "--- $* ---"
  $EX --project-root /tmp/inl-a /tmp/inl-a/inc/core.inl -- "$@" 2>&1 | head -c 200
  echo
}
t -x c++-header
t -std=c++17
t -x c++-header -std=c++17
t -x c++-header -std c++17
t -I /tmp/inl-a
t -x c++-header -I /tmp/inl-a
t -x c++-header -I /tmp/inl-a/include -I /tmp/inl-a/inc
echo "=== clang direct with -std c++17 ==="
clang-18 -fsyntax-only -x c++-header -std c++17 /tmp/inl-a/inc/core.inl; echo "rc=$?"
echo "=== clang direct with -std c++17 -I ==="
clang-18 -fsyntax-only -x c++-header -std c++17 -I /tmp/inl-a -I /tmp/inl-a/inc /tmp/inl-a/inc/core.inl; echo "rc=$?"
