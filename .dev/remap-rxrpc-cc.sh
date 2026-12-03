#!/bin/bash
# 重映射 rxrpc compile_commands.json 到独立目录
set -u
K=/mnt/d/code-space/linux-master
TGT=/mnt/d/code-space/rxrpc

python3 - "$K" "$TGT" <<'PY'
import json, sys, os
k = sys.argv[1]; tgt = sys.argv[2]
data = json.load(open('/tmp/cc.json'))
out = []
seen = set()
for e in data:
    f = e.get('file','')
    base = os.path.basename(f)
    if '/net/rxrpc/' not in f or not base.endswith('.c') or base in seen:
        continue
    seen.add(base)
    e['file'] = os.path.join(tgt, base)
    e['directory'] = k
    out.append(e)
json.dump(out, open(os.path.join(tgt,'compile_commands.json'),'w'), indent=1)
print(f'重映射 {len(out)} 个翻译单元 -> {tgt}/compile_commands.json')
PY
ls -la "$TGT/compile_commands.json"
