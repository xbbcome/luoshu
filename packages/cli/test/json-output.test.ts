/**
 * R-02 机器可读输出（--json / --ndjson）集成测试。
 *
 * 用 GraphStore 在临时目录构造最小图谱，不依赖 examples/demo 的 prebuilt 数据库，
 * 保证 clean checkout + pnpm install 后可直接运行：
 *   tsx --test packages/cli/test/*.test.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GraphStore } from '@luoshu/store';
import { CallGraph, QueryEngine } from '@luoshu/core';
import type { CodeGraph, Symbol } from '@luoshu/core';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const cliMain = join(repoRoot, 'packages/cli/src/main.ts');

function sym(usr: string, name: string, line: number, external = false): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind: 'Function',
    file: external ? '/usr/include/stdio.h' : '/src/main.c',
    line,
    col: 1,
    endLine: line,
    endCol: 10,
    linkage: external ? 'external' : 'external',
    isDefinition: !external,
    isExternal: external,
  };
}

let project: string;

before(() => {
  project = mkdtempSync(join(tmpdir(), 'luoshu-r02-'));
  const graph: CodeGraph = {
    symbols: {
      'c:@F@main#': sym('c:@F@main#', 'main', 10),
      'c:@F@init_engine': sym('c:@F@init_engine', 'init_engine', 20),
      'c:@F@printf': sym('c:@F@printf', 'printf', 1, true),
    },
    callEdges: [
      {
        callerUsr: 'c:@F@main#',
        calleeUsr: 'c:@F@init_engine',
        kind: 'direct',
        callSite: { file: '/src/main.c', line: 2, col: 3 },
        confidence: 'high',
      },
    ],
    inheritEdges: [],
    unresolvedCalls: [],
    paramBindings: [],
    translationUnits: [],
    meta: {
      projectRoot: project,
      generatedAt: '2026-01-01T00:00:00.000Z',
      clangVersion: 'test-clang',
      edgeStats: { direct: 1, 'virtual-cha': 0, 'indirect-svf': 0 },
      symbolStats: { Function: 3 },
    },
  };
  new GraphStore(join(project, '.luoshu', 'default.graph.db')).save(graph);
});

after(() => {
  rmSync(project, { recursive: true, force: true });
});

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): RunResult {
  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--import', 'tsx', cliMain, ...args],
    { cwd: repoRoot, encoding: 'utf8', env: process.env },
  );
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function json(result: RunResult): any {
  const lines = result.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1, `--json 应只输出一行，实际 ${lines.length} 行`);
  return JSON.parse(lines[0]);
}

test('stats --json：包络/schema/数据/空 stderr', () => {
  const r = runCli(['stats', project, '--json']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const v = json(r);
  assert.equal(v.schema_version, '1');
  assert.equal(v.command, 'stats');
  assert.equal(v.ok, true);
  assert.equal(v.project, project);
  assert.deepEqual(v.data.symbols, { total: 3, project: 2, external: 1 });
  assert.equal(v.data.call_edges.total, 1);
  assert.equal(v.data.call_edges.by_kind.direct, 1);
  assert.equal(v.data.generated_at, '2026-01-01T00:00:00.000Z');
});

test('symbols --json：数组 data + meta 计数 + 默认隐藏外部符号', () => {
  const r = runCli(['symbols', project, '--json', '--limit', '1']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(Array.isArray(v.data), true);
  assert.equal(v.data.length, 1);
  assert.equal(v.data[0].usr, 'c:@F@main#');
  assert.equal(v.meta.total, 2);
  assert.equal(v.meta.shown, 1);
  assert.equal(v.meta.hidden_external, 1);
  assert.equal(v.meta.system, false);
  assert.equal(v.data[0].is_external, false);
});

test('callees --json：函数、边、call_site 与 indirect_via=null', () => {
  const r = runCli(['callees', project, 'main', '--json']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(v.command, 'callees');
  assert.equal(v.function.usr, 'c:@F@main#');
  assert.equal(v.data.length, 1);
  assert.equal(v.data[0].callee.usr, 'c:@F@init_engine');
  assert.deepEqual(v.data[0].by_kind, { direct: 1, 'virtual-cha': 0, 'indirect-svf': 0 });
  assert.deepEqual(v.data[0].edges[0].call_site, { file: '/src/main.c', line: 2, col: 3 });
  assert.equal(v.data[0].edges[0].indirect_via, null);
});

test('callers --json：被调用者视角', () => {
  const r = runCli(['callers', project, 'init_engine', '--json']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(v.data[0].caller.usr, 'c:@F@main#');
  assert.equal(v.data[0].edges[0].caller_usr, 'c:@F@main#');
});

test('chain --json：路径数组，节点与边可对应', () => {
  const r = runCli(['chain', project, 'main', 'init_engine', '--json']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(v.from.usr, 'c:@F@main#');
  assert.equal(v.to.usr, 'c:@F@init_engine');
  assert.equal(v.data.length, 1);
  assert.equal(v.data[0].nodes.length, 2);
  assert.equal(v.data[0].edges.length, 1);
  assert.deepEqual(v.data[0].kinds, ['direct']);
});

test('reach --json：functions/edges 与 meta 计数一致', () => {
  const r = runCli(['reach', project, 'main', '--json']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(v.data.functions.length, 2);
  assert.equal(v.data.edges.length, 1);
  assert.equal(v.meta.function_count, 2);
  assert.equal(v.meta.edge_count, 1);
  const usrs = v.data.functions.map((s: any) => s.usr);
  assert.deepEqual(usrs.sort(), ['c:@F@init_engine', 'c:@F@main#']);
});

test('空结果 --json：data=[] 且退出码 0', () => {
  const r = runCli(['callees', project, 'printf', '--json']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.deepEqual(v.data, []);
  assert.equal(v.meta.total, 0);
});

test('--ndjson：逐行合法 JSON，callees 每条一行', () => {
  const r = runCli(['callees', project, 'main', '--ndjson']);
  assert.equal(r.status, 0);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.type, 'callee');
  assert.equal(rec.callee.usr, 'c:@F@init_engine');
});

test('--ndjson reach：summary/function/edge 三类记录', () => {
  const r = runCli(['reach', project, 'main', '--ndjson']);
  assert.equal(r.status, 0);
  const types = r.stdout
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line).type);
  assert.deepEqual(types, ['summary', 'function', 'function', 'edge']);
});

test('flag 顺序：--json 放在位置参数前不会吞掉函数名', () => {
  const r = runCli(['callees', project, '--json', 'main']);
  assert.equal(r.status, 0);
  const v = json(r);
  assert.equal(v.function.usr, 'c:@F@main#');
  assert.equal(v.data.length, 1);
});

test('参数错误：非法 limit / 缺函数 → exit 2 + usage_error', () => {
  const badLimit = runCli(['symbols', project, '--json', '--limit', 'abc']);
  assert.equal(badLimit.status, 2);
  assert.equal(json(badLimit).error.code, 'usage_error');
  const noFunc = runCli(['callees', project, '--json']);
  assert.equal(noFunc.status, 2);
  assert.equal(json(noFunc).error.code, 'usage_error');
  const both = runCli(['stats', project, '--json', '--ndjson']);
  assert.equal(both.status, 2);
  assert.equal(json(both).error.code, 'usage_error');
});

test('运行时错误：图谱不存在 → exit 1 + runtime_error', () => {
  const r = runCli(['stats', join(project, 'nope'), '--json']);
  assert.equal(r.status, 1);
  const v = json(r);
  assert.equal(v.ok, false);
  assert.equal(v.error.code, 'runtime_error');
  assert.match(v.error.message, /未找到图谱/);
  assert.match(r.stderr, /未找到图谱/);
});

test('未知命令 --json：仍输出可解析错误对象', () => {
  const r = runCli(['nope', project, '--json']);
  assert.equal(r.status, 2);
  const v = json(r);
  assert.equal(v.command, 'nope');
  assert.equal(v.ok, false);
  assert.equal(v.error.code, 'usage_error');
});

test('人类输出不受影响：callees 仍打印文本且不写 stderr', () => {
  const r = runCli(['callees', project, 'main']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /init_engine/);
  assert.match(r.stdout, /direct×1/);
});

test('core 查询层：QueryEngine.reachable 含起点且边可追溯', () => {
  const store = new GraphStore(join(project, '.luoshu', 'default.graph.db'));
  const engine = new QueryEngine(new CallGraph(store.load()));
  const r = engine.reachable('c:@F@main#', {});
  assert.equal(r.functions.length, 2);
  assert.equal(r.edges.length, 1);
  assert.equal(r.edges[0].calleeUsr, 'c:@F@init_engine');
  const paths = engine.chain('c:@F@main#', 'c:@F@init_engine', {});
  assert.equal(paths.length, 1);
  assert.equal(paths[0].kinds[0], 'direct');
});
