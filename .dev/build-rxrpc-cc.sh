#!/bin/bash
# 用内核构建系统为 net/rxrpc 生成 compile_commands.json，并把源路径重映射到独立 rxrpc 目录
set -u
K=/mnt/d/code-space/linux-master
TGT=/mnt/d/code-space/rxrpc
cd "$K"

echo "=== [1/6] defconfig ==="
make LLVM=1 defconfig >/tmp/rxrpc-build-defconfig.log 2>&1
echo "退出码=$?"

echo "=== [2/6] 启用 rxrpc 相关配置 ==="
scripts/config --enable AF_RXRPC --enable AF_RXRPC_IPV6 \
  --enable RXKAD --enable RXGK --enable RXPERF --enable AF_RXRPC_KUNIT_TEST
make LLVM=1 olddefconfig >/tmp/rxrpc-build-olddefconfig.log 2>&1
echo "退出码=$?"
echo "AF_RXRPC=$(grep -c '^CONFIG_AF_RXRPC=y' .config)"
echo "RXKAD=$(grep -c '^CONFIG_RXKAD=y' .config)"
echo "RXGK=$(grep -c '^CONFIG_RXGK=y' .config)"
echo "RXPERF=$(grep -c '^CONFIG_RXPERF=y' .config)"
echo "KUNIT=$(grep -c '^CONFIG_KUNIT=y' .config)"

echo "=== [3/6] make prepare（生成 generated 头）==="
make LLVM=1 -j20 prepare >/tmp/rxrpc-build-prepare.log 2>&1
echo "退出码=$?"
ls -la include/generated/autoconf.h include/generated/utsrelease.h 2>&1

echo "=== [4/6] 编译 net/rxrpc 对象（生成 .cmd）==="
make LLVM=1 -j20 net/rxrpc/ >/tmp/rxrpc-build-rxrpc.log 2>&1
echo "退出码=$?"
echo "生成的 .cmd 数: $(find net/rxrpc -name '*.o.cmd' 2>/dev/null | wc -l)"

echo "=== [5/6] gen_compile_commands.py ==="
python3 scripts/clang-tools/gen_compile_commands.py >/tmp/rxrpc-cc.json 2>/tmp/rxrpc-gencc.log
echo "退出码=$?  条目数=$(python3 -c 'import json;print(len(json.load(open("/tmp/rxrpc-cc.json"))))' 2>&1)"

echo "=== [6/6] 重映射到独立 rxrpc 目录 ==="
python3 - "$K" "$TGT" >/tmp/rxrpc-remap.log 2>&1 <<'PY'
import json, sys, os
k = sys.argv[1]; tgt = sys.argv[2]
data = json.load(open('/tmp/rxrpc-cc.json'))
out = []
seen = set()
for e in data:
    f = e.get('file','')
    if '/net/rxrpc/' not in f:
        continue
    base = os.path.basename(f)
    if not base.endswith('.c'):
        continue
    if base in seen:
        continue
    seen.add(base)
    e['file'] = os.path.join(tgt, base)
    e['directory'] = k
    out.append(e)
json.dump(out, open(os.path.join(tgt,'compile_commands.json'),'w'), indent=1)
print(f'重映射 {len(out)} 个翻译单元 -> {tgt}/compile_commands.json')
PY
echo "退出码=$?"
ls -la "$TGT/compile_commands.json"
