#!/bin/bash
echo "=== linux-master inl ==="
timeout 120 find /mnt/d/code-space/linux-master -iname '*.inl' 2>/dev/null | head -20
echo "=== whole D: (maxdepth 7, excluding node_modules/.git) ==="
timeout 240 find /mnt/d -maxdepth 7 \( -name node_modules -o -name .git -o -name .pnpm \) -prune -o -iname '*.inl' -print 2>/dev/null | head -40
