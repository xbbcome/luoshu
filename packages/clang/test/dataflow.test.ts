/**
 * C-03 def-use 抽取层测试：native 抽取器必须产出
 * - 定值/使用点（def/use）与声明初始化、赋值、复合赋值
 * - 成员/字段访问（read-field/write-field）与基变量、字段路径
 * - 解引用（deref）、数组下标（array-index）、调用实参（call-arg）、返回（return）
 * - 模板函数实例化的实参类型（templateArgs，C-06 配套的 C++ 模板参数生产者）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runExtract, type ClangConfig } from '../../clang/src/index.js';
import type { PartialIndex } from '../../clang/src/ast-parse.js';
import type { DataFlow } from '@luoshu/core';

const root = resolve(import.meta.dirname, '../..');
const cFixture = resolve(import.meta.dirname, 'fixtures/dataflow.fixture.c');
const cppFixture = resolve(import.meta.dirname, 'fixtures/template.fixture.cpp');
const config: ClangConfig = { clang: 'clang-18', workDir: resolve(import.meta.dirname, '..', '.tmp') };

async function extract(file: string, flags: string[]): Promise<PartialIndex> {
  const r = await runExtract({ file, directory: root, flags }, config, root);
  assert.equal(r.exitCode, 0, `extractor 失败: ${r.stderr}`);
  return JSON.parse(r.stdout) as PartialIndex;
}

/** native 抽取器输出 symbols 为数组，统一按 USR 建索引再按函数名过滤。 */
function flows(idx: PartialIndex, funcName: string): DataFlow[] {
  const byUsr = new Map(Object.values(idx.symbols).map((s) => [s.usr, s]));
  return idx.dataFlows.filter((f) => byUsr.get(f.funcUsr)?.name === funcName);
}

test('C-03：def/use/read-field/deref/array-index/call-arg/return 七种 kind 齐全', async () => {
  const idx = await extract(cFixture, ['-std=c11']);
  assert.ok(idx.dataFlows.length > 0, '抽取器必须产出 dataFlows');
  const kinds = new Set(idx.dataFlows.map((f) => f.kind));
  for (const k of ['def', 'use', 'read-field', 'deref', 'array-index', 'call-arg', 'return'] as const) {
    assert.ok(kinds.has(k), `缺少 kind=${k}，实际 ${[...kinds].join(',')}`);
  }
});

test('C-03：字段访问记录基变量与字段路径（p->value）', async () => {
  const idx = await extract(cFixture, ['-std=c11']);
  const row = flows(idx, 'list_sum').find((f) => f.fieldText === 'p->value');
  assert.ok(row, 'list_sum 应有 p->value 的 read-field 行');
  assert.equal(row!.kind, 'read-field');
  assert.equal(row!.baseVar, 'p');
  assert.ok(row!.line > 0);
});

test('C-03：指针解引用（*pp）与结构体数组（items[i].weight）', async () => {
  const idx = await extract(cFixture, ['-std=c11']);
  const deref = flows(idx, 'first_value').find((f) => f.kind === 'deref');
  assert.ok(deref, 'first_value 应有 *pp 的 deref 行');
  const arr = flows(idx, 'total_weight').find((f) => f.kind === 'array-index');
  assert.ok(arr, 'total_weight 应有 items[i] 的 array-index 行');
  assert.ok(arr!.fieldText?.includes('items['), `字段路径应包含下标，实际 ${arr!.fieldText}`);
});

test('C-03：调用实参与形参绑定（call_add 的实参 1/2）', async () => {
  const idx = await extract(cFixture, ['-std=c11']);
  const args = flows(idx, 'call_add').filter((f) => f.kind === 'call-arg');
  assert.ok(args.length >= 1, 'call_add 应产出 call-arg 行');
});

test('C-03：形参在函数入口记 def（param）', async () => {
  const idx = await extract(cFixture, ['-std=c11']);
  const param = flows(idx, 'list_sum').find((f) => f.kind === 'def' && f.stmtKind === 'param');
  assert.ok(param, 'list_sum 的 head 形参应有 def 行');
  assert.equal(param!.varName, 'head');
});

test('C-06 配套：模板函数实例化产出实参类型 templateArgs', async () => {
  const idx = await extract(cppFixture, ['-std=c++17']);
  const maxima = Object.values(idx.symbols).filter((s) => s.name === 'maximum' && (s.templateArgs?.length ?? 0) > 0);
  const args = maxima.map((s) => s.templateArgs!.join(',')).sort();
  assert.deepEqual(args, ['double', 'int'], `maximum 的实例化实参应为 int/double，实际 ${JSON.stringify(args)}`);
});
