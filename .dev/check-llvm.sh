#!/bin/bash
for c in clang ld.lld llvm-ar llvm-nm llvm-objcopy llvm-objdump llvm-readelf llvm-strings llvm-strip; do
  p=$(command -v "$c" 2>/dev/null)
  if [ -n "$p" ]; then echo "OK    $c -> $p"; else echo "MISS  $c"; fi
done
