#!/bin/bash
# 下载并解压 Linux 7.3.7 源码（清华镜像优先）
set -u
DST=/opt/linux-src
mkdir -p "$DST"
cd "$DST"

TARBALL=linux-7.3.7.tar.xz
URLS=(
  'https://mirrors.tuna.tsinghua.edu.cn/kernel/v7.x/linux-7.3.7.tar.xz'
  'https://mirrors.aliyun.com/linux-kernel/v7.x/linux-7.3.7.tar.xz'
  'https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.7.tar.xz'
)

if [ ! -f "$TARBALL" ]; then
  for u in "${URLS[@]}"; do
    echo "=== 尝试下载 $u ==="
    curl -L -o "$TARBALL" "$u" --retry 2 -C - 2>&1 | tail -3
    sz=$(stat -c%s "$TARBALL" 2>/dev/null || echo 0)
    echo "当前大小=$sz / 期望 162692888"
    if [ "$sz" -ge 162692888 ]; then echo "下载完成"; break; fi
    echo "不完整，换下一个镜像"
  done
fi

echo "=== 最终大小=$(stat -c%s "$TARBALL" 2>/dev/null || echo 0) ==="

echo "=== 解压 ==="
if [ ! -d linux-7.3.7 ]; then
  tar -xf "$TARBALL" 2>&1
  echo "解压退出码=$?"
fi

echo "=== 校验 net/rxrpc 文件数 ==="
ls /opt/linux-src/linux-7.3.7/net/rxrpc/*.c 2>&1 | wc -l
echo "=== include/trace/events/rxrpc.h ==="
grep -c 'RXRPC_CA_CONGEST_AVOIDANCE' /opt/linux-src/linux-7.3.7/include/trace/events/rxrpc.h 2>&1
