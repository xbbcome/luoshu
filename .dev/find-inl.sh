#!/bin/bash
cd /mnt/d/code-space || exit 1
echo "=== all *.inl (excluding linux-master/node_modules/.git) ==="
timeout 180 find . -path ./linux-master -prune -o -path '*/node_modules' -prune -o -path '*/.git' -prune -o -iname '*.inl' -print 2>/dev/null | head -40
echo "=== per-dir quick check ==="
for d in cpp-code-graph gstack Understand-Anything Vulnerability-Pattern-Library src target WiseScheduler excavator hermes-agent; do
  if [ -d "$d" ]; then
    n=$(find "$d" -maxdepth 4 -iname '*.inl' 2>/dev/null | wc -l)
    echo "[$d] inl=$n"
  fi
done
