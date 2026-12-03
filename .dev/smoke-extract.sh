#!/bin/bash
# 单文件冒烟测试：验证 caller 归属修复 + 噪声过滤
cd /mnt/d/code-space/linux-master || exit 1
/mnt/d/code-space/luoshu-code-ds/packages/clang/native/luoshu-extract \
  --project-root /mnt/d/code-space/rxrpc \
  /mnt/d/code-space/rxrpc/af_rxrpc.c -- \
  -nostdinc \
  -I./arch/x86/include -I./arch/x86/include/generated \
  -I./include -I./include -I./arch/x86/include/uapi \
  -I./arch/x86/include/generated/uapi -I./include/uapi -I./include/generated/uapi \
  -include ./include/linux/compiler-version.h \
  -include ./include/linux/kconfig.h \
  -include ./include/linux/compiler_types.h \
  -D__KERNEL__ --target=x86_64-linux-gnu \
  -fshort-wchar -funsigned-char -fno-common -fno-PIE -fno-strict-aliasing \
  -std=gnu11 -fms-extensions -O2 \
  '-DKBUILD_MODFILE="net/rxrpc/rxrpc"' \
  '-DKBUILD_BASENAME="af_rxrpc"' \
  '-DKBUILD_MODNAME="rxrpc"' \
  -D__KBUILD_MODNAME=rxrpc \
  > /tmp/af_rxrpc.extract.json 2>/tmp/af_rxrpc.extract.err
echo "exit=$?  size=$(stat -c%s /tmp/af_rxrpc.extract.json)  err=$(stat -c%s /tmp/af_rxrpc.extract.err)"
