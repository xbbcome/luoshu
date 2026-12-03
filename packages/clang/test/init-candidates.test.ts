import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runExtract, type ClangConfig } from '../src/index.js';
import type { PartialIndex } from '../src/ast-parse.js';

const fixture = resolve(import.meta.dirname, 'fixtures/init_candidates.fixture.c');
const root = resolve(import.meta.dirname, '../..');
const config: ClangConfig = { clang: 'clang-18', workDir: resolve(import.meta.dirname, '..', '.tmp') };

test('R-07：函数指针初始化候选解析（字段/全局变量/数组），已解析调用点不再进 unresolved', async () => {
  const r = await runExtract({ file: fixture, directory: root, flags: ['-std=c11'] }, config, root);
  assert.equal(r.exitCode, 0, `extractor 失败: ${r.stderr}`);
  const parsed = JSON.parse(r.stdout) as PartialIndex & {
    unresolvedCalls: { reason: string }[];
  };
  const initEdges = parsed.callEdges.filter((e) => e.kind === 'indirect-svf');
  // 3 个调用点：字段（1 目标）、全局变量（1 目标）、数组（2 目标）
  assert.equal(initEdges.length, 4);
  const byLine = new Map<number, number>();
  for (const e of initEdges) byLine.set(e.callSite.line, (byLine.get(e.callSite.line) ?? 0) + 1);
  assert.equal(byLine.get(17), 1, 'my_ops.on_event 应解析出 1 个候选');
  assert.equal(byLine.get(18), 1, 'g_cb 应解析出 1 个候选');
  assert.equal(byLine.get(19), 2, 'arr[0] 应解析出 2 个候选（a、b）');
  for (const e of initEdges) {
    const pts = e.pointsToSet ?? [];
    assert.ok(pts.length > 0, '初始化候选边必须带 pointsToSet');
    assert.equal(e.confidence, 'low');
  }
  // 三个调用点都已解析，不应再留在 unresolved 里
  assert.equal(parsed.unresolvedCalls.length, 0);
});
