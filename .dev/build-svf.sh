#!/usr/bin/env bash
# 构建 SVF（仅 svf-bridge 目标 + 其依赖的 SvfCore/SvfLLVM 库）
set -euo pipefail

REPO=/mnt/d/code-space/luoshu-code-ds
SVF="$REPO/.dev/svf"
LLVM_DIR="${LLVM_DIR:-/usr/lib/llvm-18/lib/cmake/llvm}"
JOBS="${JOBS:-20}"

echo "[build-svf] cmake 配置 ..."
cmake -DLLVM_DIR="$LLVM_DIR" -DCMAKE_BUILD_TYPE=Release -DSVF_WARN_AS_ERROR=OFF -S "$SVF" -B "$SVF/build"

echo "[build-svf] 编译 svf-bridge（含依赖库）..."
cmake --build "$SVF/build" -j"$JOBS" --target svf-bridge

echo "[build-svf] 产物："
ls -la "$SVF/build/bin/svf-bridge"
echo "BUILD_DONE"
