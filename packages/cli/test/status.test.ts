/**
 * R-04 可信度报告（status / status --strict）集成测试。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GraphStore } from '@luoshu/store';
import type { CodeGraph, Symbol } from '@luoshu/core';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const cliMain = join(repoRoot, 'packages/cli/src/main.ts');

function sym(usr: string, name: string, line: number): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind: 'Function',
    file: '/src/main.c',
    line,
    col: 1,
    endLine: line,
    endCol: 10,
    linkage: 'external',
    isDefinition: true,
    isExternal: false,
  };
}

function graphOf(project: string, status: 'ok' | 'parse-error', note?: string): CodeGraph {
  return {
    symbols: {
      'c:@F@main#': sym('c:@F@main#', 'main', 10),
      'c:@F@init_engine': sym('c:@F@init_engine', 'init_engine', 20),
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
    translationUnits: [{ file: '/src/main.c', flags: [], status, note }],
    meta: {
      projectRoot: project,
      generatedAt: '2026-01-01T00:00:00.000Z',
      clangVersion: 'test-clang',
      edgeStats: { direct: 1, 'virtual-cha': 0, 'indirect-svf': 0 },
      symbolStats: { Function: 2 },
    },
  };
}

let goodProject: string;
let badProject: string;

before(() => {
  goodProject = mkdtempSync(join(tmpdir(), 'luoshu-r04-good-'));
  new GraphStore(join(goodProject, '.luoshu', 'default.graph.db')).save(
    graphOf(goodProject, 'ok'),
  );

  badProject = mkdtempSync(join(tmpdir(), 'luoshu-r04-bad-'));
  const bad = graphOf(badProject, 'parse-error', 'syntax error at line 3');
  bad.unresolvedCalls = [
    {
      siteFile: '/src/main.c',
      siteLine: 5,
      siteCol: 1,
      callerUsr: 'c:@F@main#',
      calleeRaw: 'cb',
      reason: 'ptr-field',
      tuFile: '/src/main.c',
      confidence: 'none',
    },
  ];
  new GraphStore(join(badProject, '.luoshu', 'default.graph.db')).save(bad);
});

after(() => {
  rmSync(goodProject, { recursive: true, force: true });
  rmSync(badProject, { recursive: true, force: true });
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

test('status --json：正常图谱，质量 OK，退出 0', () => {
  const r = runCli(['status', goodProject, '--json']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const v = JSON.parse(r.stdout);
  assert.equal(v.command, 'status');
  assert.equal(v.ok, true);
  assert.equal(v.data.symbols.total, 2);
  assert.equal(v.data.call_edges.total, 1);
  assert.deepEqual(v.data.translation_units.by_status, { ok: 1 });
  assert.equal(v.data.translation_units.parse_failures, 0);
  assert.equal(v.data.quality.ok, true);
  assert.deepEqual(v.data.quality.problems, []);
  assert.equal(v.data.resolve_rate.rate, null);
});

test('status --strict：正常图谱退出 0', () => {
  const r = runCli(['status', goodProject, '--strict']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /质量: OK/);
});

test('坏 TU：status 展示 parse-error，--strict 退出 1', () => {
  const r = runCli(['status', badProject, '--json']);
  assert.equal(r.status, 0);
  const v = JSON.parse(r.stdout);
  assert.equal(v.data.translation_units.parse_failures, 1);
  assert.equal(v.data.unresolved.total, 1);
  assert.equal(v.data.quality.ok, false);
  assert.match(v.data.quality.problems.join('\n'), /解析失败/);

  const strict = runCli(['status', badProject, '--strict']);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /parse-error 1/);
  assert.match(strict.stdout, /质量: 有问题/);
});

test('--min-resolve-rate：没有解析数据时 strict 失败', () => {
  const r = runCli(['status', badProject, '--strict', '--min-resolve-rate', '0.3']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /间接调用解析率/);
});

test('--min-resolve-rate 非法 → exit 2', () => {
  const r = runCli(['status', goodProject, '--json', '--min-resolve-rate', '1.5']);
  assert.equal(r.status, 2);
  const v = JSON.parse(r.stdout);
  assert.equal(v.error.code, 'usage_error');

  const bad = runCli(['status', goodProject, '--min-resolve-rate', 'abc']);
  assert.equal(bad.status, 2);
});

test('status --ndjson → exit 2（暂不支持）', () => {
  const r = runCli(['status', goodProject, '--ndjson']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /暂不支持/);
});

test('图谱不存在 → exit 1 + runtime_error', () => {
  const r = runCli(['status', join(goodProject, 'nope'), '--json']);
  assert.equal(r.status, 1);
  const v = JSON.parse(r.stdout);
  assert.equal(v.error.code, 'runtime_error');
  assert.match(v.error.message, /未找到图谱/);
});
