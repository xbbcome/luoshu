#!/usr/bin/env bash
set -e
cd /mnt/d/code-space/luoshu-code-ds
for p in core clang store svf cli; do
  echo "--- $p ---"
  npx tsc --noEmit -p "packages/$p/tsconfig.json" 2>&1 | tail -5
done
echo ALL_DONE
