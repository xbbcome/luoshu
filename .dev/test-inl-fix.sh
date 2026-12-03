#!/bin/bash
set -u
CLI=/mnt/d/code-space/luoshu-code-ds
cd "$CLI" || exit 1
echo "===== typecheck ====="
pnpm typecheck 2>&1 | tail -5
echo "===== regen test projects ====="
bash "$CLI/.dev/mk-inl-test.sh"
echo "===== A: header-only project ====="
pnpm exec tsx packages/cli/src/main.ts index /tmp/inl-a 2>&1 | grep -v Experimental | grep -v trace-warnings
echo "--- A symbols ---"
pnpm exec tsx packages/cli/src/main.ts symbols /tmp/inl-a --limit 30 2>&1 | grep -v Experimental | grep -v trace-warnings
echo "--- A stats ---"
pnpm exec tsx packages/cli/src/main.ts stats /tmp/inl-a 2>&1 | grep -v Experimental | grep -v trace-warnings | tail -10
echo "===== B: .c includes .inl (regression) ====="
pnpm exec tsx packages/cli/src/main.ts index /tmp/inl-b 2>&1 | grep -v Experimental | grep -v trace-warnings
echo "--- B symbols ---"
pnpm exec tsx packages/cli/src/main.ts symbols /tmp/inl-b --limit 20 2>&1 | grep -v Experimental | grep -v trace-warnings
