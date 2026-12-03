/**
 * C-04 / C-05 抽取层测试：native 抽取器必须产出
 * - 函数指针初始化器的可确定目标（pointsToSet）
 * - typedef 展开链 / 底层类型
 * - 函数签名规范化
 * - 宏常量节点（kind=Macro）与 fromMacro 标记
 * 未解析的间接调用（handlers[0](1)）必须进 unresolvedCalls，不静默丢弃。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runExtract, type ClangConfig } from '../../clang/src/index.js';
import type { PartialIndex } from '../../clang/src/ast-parse.js';
import type { Symbol as Sym } from '@luoshu/core';

const fixture = resolve(import.meta.dirname, 'fixtures/c04c05.fixture.c');
const root = resolve(import.meta.dirname, '../..');

const config: ClangConfig = { clang: 'clang-18', workDir: resolve(import.meta.dirname, '..', '.tmp') };

async function extract(): Promise<PartialIndex> {
  const r = await runExtract({ file: fixture, directory: root, flags: ['-std=c11'] }, config, root);
  assert.equal(r.exitCode, 0, `extractor 失败: ${r.stderr}`);
  return JSON.parse(r.stdout) as PartialIndex;
}

function findByName(idx: PartialIndex, name: string): Sym[] {
  return Object.values(idx.symbols).filter((s) => s.name === name);
}

test('C-04：函数指针数组/结构体字段初始化解析出候选目标', async () => {
  const idx = await extract();
  const handlers = findByName(idx, 'handlers')[0]!;
  assert.ok(handlers, 'handlers 符号应存在');
  const names = (handlers.pointsToSet ?? []).map((u) => Object.values(idx.symbols).find((s) => s.usr === u)?.name ?? u);
  assert.deepEqual(names.sort(), ['handle_a', 'handle_b']);
  const h = findByName(idx, 'h')[0]!;
  assert.ok(h.pointsToSet?.length === 1, `h 的候选目标应为 1 个，实际 ${JSON.stringify(h.pointsToSet)}`);
  const hTarget = Object.values(idx.symbols).find((s) => s.usr === h.pointsToSet![0]);
  assert.equal(hTarget?.name, 'handle_a');
});

test('C-04/R-07：数组下标间接调用按初始化候选解析（不再静默丢为未解析）', async () => {
  const idx = await extract();
  const u = idx.unresolvedCalls.find((x) => (x.calleeRaw ?? '').includes('handlers'));
  assert.equal(u, undefined, 'handlers[0](1) 有初始化候选，不应再记为未解析');
  const edges = idx.callEdges.filter((e) => e.kind === 'indirect-svf' && e.callSite.line === 26);
  assert.equal(edges.length, 2, 'handlers[0] 应解出 handle_a / handle_b 两个候选');
  for (const e of edges) assert.equal(e.confidence, 'low');
});

test('C-05：typedef 链与底层类型', async () => {
  const idx = await extract();
  const m2 = findByName(idx, 'my_int2')[0]!;
  assert.deepEqual(m2.typedefChain, ['my_int2', 'my_int', 'unsigned int']);
  assert.equal(m2.underlyingType, 'unsigned int');
  const ft2 = findByName(idx, 'fn_t2')[0]!;
  assert.deepEqual(ft2.typedefChain, ['fn_t2', 'fn_t', 'int (*)(int)']);
  assert.equal(ft2.underlyingType, 'int (*)(int)');
});

test('C-05：函数签名规范化', async () => {
  const idx = await extract();
  const use = findByName(idx, 'use')[0]!;
  assert.deepEqual(use.signatureInfo, { params: [], variadic: false });
  const hc = findByName(idx, 'handle_c')[0]!;
  assert.deepEqual(hc.signatureInfo?.params, [{ type: 'int', name: 'v' }]);
});

test('C-05：宏常量节点（函数式宏跳过）与 fromMacro', async () => {
  const idx = await extract();
  const max = findByName(idx, 'MAX_HANDLERS')[0]!;
  assert.equal(max.kind, 'Macro');
  assert.equal(max.fromMacro, true);
  assert.equal(max.typeText, '8');
  assert.equal(max.linkage, 'none');
  assert.equal(findByName(idx, 'CALL').length, 0, '函数式宏不应建节点');
  const hc = findByName(idx, 'handle_c')[0]!;
  assert.equal(hc.fromMacro, true, '宏展开定义的函数应标 fromMacro');
  const plain = findByName(idx, 'handle_a')[0]!;
  assert.equal(plain.fromMacro, undefined);
});

test('C-05：宏常量捕获率 = 常量宏数（总数 − 函数式宏数）', async () => {
  const cppFixture = resolve(import.meta.dirname, 'fixtures/c05_macros.cpp');
  const r = await runExtract(
    { file: cppFixture, directory: root, flags: ['-std=c++17'] },
    config,
    root,
  );
  assert.equal(r.exitCode, 0, `extractor 失败: ${r.stderr}`);
  const idx = JSON.parse(r.stdout) as PartialIndex;

  // 源码事实：6 个 #define，其中 4 个函数式宏、2 个常量宏（直接读夹具，避免测试里手填数字）。
  const source = readFileSync(cppFixture, 'utf8');
  const allDefines = [...source.matchAll(/^#define\s+([A-Za-z_]\w*)/gm)].map((m) => m[1]);
  const functionLike = [...source.matchAll(/^#define\s+([A-Za-z_]\w*)\s*\(/gm)].map((m) => m[1]);
  assert.equal(allDefines.length, 6, '夹具应有 6 个 #define');
  assert.equal(functionLike.length, 4, '夹具应有 4 个函数式宏');

  // 抽取器按项目根扫描宏：按文件过滤出本夹具贡献的宏节点。
  const fileMacros = Object.values(idx.symbols).filter(
    (s) => s.kind === 'Macro' && (s.file ?? '').endsWith('/c05_macros.cpp'),
  );
  assert.deepEqual(
    fileMacros.map((s) => s.name).sort(),
    ['C05_A', 'C05_B'],
    '常量宏应全部建节点，函数式宏不建节点',
  );
  // 捕获率：常量宏节点数 === 总宏数 − 函数式宏数（函数式宏一个都不建）。
  assert.equal(fileMacros.length, allDefines.length - functionLike.length);
  for (const m of fileMacros) {
    assert.equal(m.fromMacro, true, `${m.name} 应标记 fromMacro`);
    assert.equal(m.linkage, 'none');
    assert.equal(m.kind, 'Macro');
  }
  const byName = new Map(fileMacros.map((s) => [s.name, s]));
  assert.equal(byName.get('C05_A')?.typeText, '11');
  assert.equal(byName.get('C05_B')?.typeText, '22');
  for (const fn of functionLike) {
    assert.equal(findByName(idx, fn).length, 0, `函数式宏 ${fn} 不应建节点`);
  }
});
