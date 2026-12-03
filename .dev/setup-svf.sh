#!/usr/bin/env bash
# 克隆 SVF 源码（LLVM 18 兼容），打印版本与 LLVM 依赖供后续构建决策。
# 网络：github 被屏蔽；可用 gitclone.com / ghproxy.net / gitee 镜像。
set -e
DIR=/mnt/d/code-space/luoshu-code-ds/.dev/svf
mkdir -p "$(dirname "$DIR")"
if [ -d "$DIR/.git" ]; then
  echo "[svf] 已存在，跳过克隆"
else
  echo "[svf] 克隆 SVF ..."
  ok=0
  # 1) gitclone.com 代理 github
  if git clone --depth 1 https://gitclone.com/github.com/SVF-tools/SVF.git "$DIR" 2>/tmp/svf-clone.err; then
    ok=1
  # 2) ghproxy.net 代理 github
  elif git clone --depth 1 https://ghproxy.net/https://github.com/SVF-tools/SVF.git "$DIR" 2>>/tmp/svf-clone.err; then
    ok=1
  # 3) 直接 github（可能被墙，但偶尔通）
  elif git clone --depth 1 https://github.com/SVF-tools/SVF.git "$DIR" 2>>/tmp/svf-clone.err; then
    ok=1
  fi
  if [ "$ok" != 1 ]; then
    echo "[svf] 所有镜像克隆失败：" >&2
    tail -5 /tmp/svf-clone.err >&2 || true
    exit 1
  fi
fi
cd "$DIR"
echo "[svf] commit: $(git log -1 --format='%h %s')"
echo "[svf] tags(最近): $(git tag --sort=-creatordate 2>/dev/null | head -5 | tr '\n' ' ')"
echo "--- LLVM 版本依赖线索 ---"
grep -rniE "llvm.*(REQUIRED|VERSION|find_package)" CMakeLists.txt include/SVF/Config/*.cmake.in 2>/dev/null | head -20 || true
echo "--- 顶层文件 ---"
ls -1
