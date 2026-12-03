#!/bin/bash
# 补齐 LLVM-18 工具软链（内核 LLVM=1 构建需要）
set -e
B=/usr/lib/llvm-18/bin
for t in llvm-nm llvm-objcopy llvm-objdump llvm-readelf llvm-strings llvm-strip ld.lld; do
  if [ ! -e "/usr/local/bin/$t" ]; then
    ln -s "$B/$t" "/usr/local/bin/$t"
    echo "linked $t"
  else
    echo "exists $t"
  fi
done
