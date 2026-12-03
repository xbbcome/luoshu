// 抽取层（ast-parse 回退路径）测试：C-01 未解析调用点 + C-02 实参↔形参绑定。
// 依赖 clang（默认 clang-18，可用 LUOSHU_CLANG 覆盖）；命令：pnpm test。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runAstDump, resolveClang } from '../src/driver.js';
import { parseAstJson } from '../src/ast-parse.js';
import type { PartialIndex } from '../src/ast-parse.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'bindings.fixture.cpp');

let cached: Promise<PartialIndex> | undefined;

/** clang 只解析一次，多个断言共用产物（避免重复跑 clang）。 */
function extract(): Promise<PartialIndex> {
  cached ??= (async () => {
    const work = mkdtempSync(join(tmpdir(), 'luoshu-ast-'));
    try {
      const res = await runAstDump(
        { file: fixture, directory: here, flags: ['-std=c++17'] },
        { clang: resolveClang(), workDir: work },
      );
      assert.equal(res.exitCode, 0, `clang 解析失败：${res.error ?? res.stderr}`);
      return parseAstJson(res.stdout, fixture);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  })();
  return cached;
}

function findSym(idx: PartialIndex, qualifiedName: string): string {
  const entries = Object.entries(idx.symbols);
  const hit = entries.find(([, s]) => s.qualifiedName === qualifiedName);
  assert.ok(hit, `缺少符号 ${qualifiedName}；有：${entries
    .map(([, s]) => s.qualifiedName)
    .filter((q) => q.includes(qualifiedName.split('::').pop()!))
    .slice(0, 10)
    .join(', ')}`);
  return hit[1].usr;
}

function findCtor(idx: PartialIndex, qualifiedName: string): string {
  const hit = Object.values(idx.symbols).find(
    (s) => s.kind === 'Constructor' && s.qualifiedName === qualifiedName,
  );
  assert.ok(hit, `缺少构造函数 ${qualifiedName}`);
  return hit.usr;
}

test('C-02：直接调用记录实参↔形参绑定（positional）', async () => {
  const idx = await extract();
  const caller = findSym(idx, 'demo::call_plain');
  const callee = findSym(idx, 'demo::plain');
  const binds = idx.paramBindings.filter((b) => b.callerUsr === caller && b.calleeUsr === callee);
  assert.equal(binds.length, 2, 'plain 有两个实参，应记录两条绑定');
  assert.deepEqual(
    binds.map((b) => b.argIndex),
    [0, 1],
  );
  assert.ok(binds.every((b) => b.mapping === 'positional'));
  assert.equal(binds[0].argExpr, 'add(1, 2)');
  assert.equal(binds[1].argExpr, '3');
  const params = Object.values(idx.symbols).filter(
    (s) => s.kind === 'Parameter' && s.parentUsr === callee,
  );
  assert.equal(binds[0].formalUsr, params[0].usr);
  assert.equal(binds[0].formalIndex, 0);
});

test('C-02：可变参数记 vararg，默认参数记 default', async () => {
  const idx = await extract();
  const variadicCaller = findSym(idx, 'demo::call_variadic');
  const variadic = findSym(idx, 'demo::variadic');
  const varargBind = idx.paramBindings.find(
    (b) => b.callerUsr === variadicCaller && b.calleeUsr === variadic && b.argIndex === 1,
  );
  assert.ok(varargBind, 'variadic 第 2 个实参应记录');
  assert.equal(varargBind.mapping, 'vararg');

  const defaultCaller = findSym(idx, 'demo::call_default');
  const defaulted = findSym(idx, 'demo::defaulted');
  const defBind = idx.paramBindings.find(
    (b) => b.callerUsr === defaultCaller && b.calleeUsr === defaulted && b.mapping === 'default',
  );
  assert.ok(defBind, 'defaulted(9) 应补出 b 的 default 绑定');
  assert.equal(defBind.formalIndex, 1);
  assert.equal(defBind.argExpr, undefined);
});

test('C-01：函数指针字段/数组/形参调用记为未解析点，不静默丢弃', async () => {
  const idx = await extract();
  const reasons = new Set(idx.unresolvedCalls.map((c) => c.reason));
  assert.ok(reasons.has('ptr-field'), `应含 ptr-field；实际 ${[...reasons].join(',')}`);
  assert.ok(reasons.has('array-of-fnptr'), `应含 array-of-fnptr；实际 ${[...reasons].join(',')}`);
  for (const c of idx.unresolvedCalls) {
    assert.ok(c.siteFile.length > 0, 'AST 侧未解析点必须有文件位置');
    assert.ok(c.siteLine > 0, 'AST 侧未解析点必须有行号');
    assert.equal(c.confidence, 'none');
  }
  const memberCaller = findSym(idx, 'demo::call_member');
  const fieldUnresolved = idx.unresolvedCalls.find(
    (c) => c.callerUsr === memberCaller && c.reason === 'ptr-field',
  );
  assert.ok(fieldUnresolved, 'e->on_event(7) 应记录 ptr-field');
  const arrayCaller = findSym(idx, 'demo::call_array');
  assert.ok(
    idx.unresolvedCalls.some((c) => c.callerUsr === arrayCaller && c.reason === 'array-of-fnptr'),
    'cbs[0](5) 应记录 array-of-fnptr',
  );
});

test('C-02：构造调用绑定 + 虚函数调用置信度', async () => {
  const idx = await extract();
  const maker = findSym(idx, 'demo::make_point');
  const ctor = findCtor(idx, 'demo::Point::Point');
  const ctorBinds = idx.paramBindings.filter(
    (b) => b.callerUsr === maker && b.calleeUsr === ctor,
  );
  assert.equal(ctorBinds.length, 2, 'Point(1, 2) 应记录两条构造绑定');
  assert.ok(ctorBinds.every((b) => b.mapping === 'positional'));

  const virtualEdges = idx.callEdges.filter((e) => e.kind === 'virtual-cha');
  assert.ok(virtualEdges.length > 0, 'Base::run 应产生 virtual-cha 边');
  assert.ok(virtualEdges.every((e) => e.confidence === 'medium'));
  assert.ok(
    idx.callEdges.every((e) => (e.kind === 'direct' ? e.confidence === 'high' : true)),
    'direct 边置信度应为 high',
  );
});

test('C-02：形参与局部变量有作用域父符号', async () => {
  const idx = await extract();
  const params = Object.values(idx.symbols).filter((s) => s.kind === 'Parameter');
  assert.ok(params.length > 0);
  assert.ok(
    params.every((s) => typeof s.parentUsr === 'string' && s.parentUsr.length > 0),
    `形参缺 parentUsr：${params.filter((s) => !s.parentUsr).map((s) => `${s.name}@${s.file}:${s.line}`).join(',')}`,
  );
  const localFn = findSym(idx, 'demo::local_scope');
  const local = Object.values(idx.symbols).find(
    (s) => s.kind === 'LocalVariable' && s.name === 'local',
  );
  assert.ok(local, '局部变量 local 应被收集');
  assert.equal(local.parentUsr, localFn);
});

test('C-04：文件作用域函数指针数组初始化解析出候选目标', async () => {
  const idx = await extract();
  const table = Object.values(idx.symbols).find((s) => s.qualifiedName === 'demo::table');
  assert.ok(table, 'demo::table 应被收集为 Variable');
  assert.equal(table!.kind, 'Variable');
  assert.ok(table!.pointsToSet?.length === 1, `候选目标应为 1 个：${JSON.stringify(table!.pointsToSet)}`);
  const target = Object.values(idx.symbols).find((s) => s.usr === table!.pointsToSet![0]);
  assert.equal(target?.name, 'handler');
});

test('C-05：typedef 展开链与函数签名规范化（AST 回退路径）', async () => {
  const idx = await extract();
  const cb = Object.values(idx.symbols).find((s) => s.name === 'callback_t');
  assert.ok(cb, 'callback_t 应被收集');
  assert.deepEqual(cb!.typedefChain, ['callback_t', 'void (*)(int)']);
  assert.equal(cb!.underlyingType, 'void (*)(int)');
  const plain = Object.values(idx.symbols).find((s) => s.qualifiedName === 'demo::plain');
  assert.deepEqual(plain!.signatureInfo, {
    params: [
      { type: 'int', name: 'a' },
      { type: 'int', name: 'b' },
    ],
    variadic: false,
  });
  const variadic = Object.values(idx.symbols).find((s) => s.qualifiedName === 'demo::variadic');
  assert.equal(variadic!.signatureInfo?.variadic, true);
  assert.equal(variadic!.signatureInfo?.params[0].name, 'first');
});

test('C-05：宏展开的符号标 fromMacro', async () => {
  const idx = await extract();
  const macroFn = Object.values(idx.symbols).find((s) => s.name === 'macro_declared');
  assert.ok(macroFn, 'DECLARE_FN(macro_declared) 应被收集');
  assert.equal(macroFn!.fromMacro, true);
  const direct = Object.values(idx.symbols).find((s) => s.qualifiedName === 'demo::add');
  assert.equal(direct!.fromMacro, undefined);
});

