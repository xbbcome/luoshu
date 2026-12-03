/**
 * C-03 / C-06 CLI 集成测试：flow / entries / reach --entries。
 * 用临时 GraphStore 构造最小图谱，保证 clean checkout 可跑。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GraphStore } from '@luoshu/store';
import type { CodeGraph, DataFlow, EntryPoint, Symbol } from '@luoshu/core';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const cliMain = join(repoRoot, 'packages/cli/src/main.ts');

function sym(usr: string, name: string, line: number, external = false): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind: 'Function',
    file: external ? '/usr/include/stdio.h' : '/src/a.c',
    line,
    col: 1,
    endLine: line,
    endCol: 10,
    linkage: 'external',
    isDefinition: !external,
    isExternal: external,
  };
}

const flowX: DataFlow = {
  funcUsr: 'c:@F@main#',
  varUsr: 'c:@F@main#@x',
  varName: 'x',
  kind: 'def',
  file: '/src/a.c',
  line: 2,
  col: 3,
  stmtKind: 'decl-init',
};
const flowField: DataFlow = {
  funcUsr: 'c:@F@main#',
  kind: 'read-field',
  file: '/src/a.c',
  line: 3,
  col: 5,
  baseVar: 'p',
  fieldText: 'p->value',
};
const entryMain: EntryPoint = {
  funcUsr: 'c:@F@main#',
  name: 'main',
  kind: 'process',
  source: 'main',
  confidence: 'high',
  file: '/src/a.c',
  line: 1,
};
const entryOp: EntryPoint = {
  funcUsr: 'c:@F@op_send',
  name: 'op_send',
  kind: 'lib-api',
  source: 'op-table:g_ops',
  confidence: 'medium',
  file: '/src/a.c',
  line: 7,
};

let project: string;

before(() => {
  project = mkdtempSync(join(tmpdir(), 'luoshu-flow-'));
  const graph: CodeGraph = {
    symbols: {
      'c:@F@main#': sym('c:@F@main#', 'main', 1),
      'c:@F@helper': sym('c:@F@helper', 'helper', 5),
      'c:@F@op_send': sym('c:@F@op_send', 'op_send', 7),
      'c:@F@printf': sym('c:@F@printf', 'printf', 1, true),
    },
    callEdges: [
      {
        callerUsr: 'c:@F@main#',
        calleeUsr: 'c:@F@helper',
        kind: 'direct',
        callSite: { file: '/src/a.c', line: 2, col: 2 },
        confidence: 'high',
      },
      {
        callerUsr: '<external>',
        calleeUsr: 'c:@F@op_send',
        kind: 'external-entry',
        callSite: { file: '', line: 0, col: 0 },
        confidence: 'low',
      },
    ],
    inheritEdges: [],
    unresolvedCalls: [],
    paramBindings: [],
    dataFlows: [flowX, flowField],
    entryPoints: [entryMain, entryOp],
    translationUnits: [],
    meta: {
      projectRoot: project,
      generatedAt: '2026-01-01T00:00:00.000Z',
      edgeStats: { direct: 1, 'external-entry': 1 },
      symbolStats: { Function: 4 },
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

function json(r: RunResult): Record<string, unknown> {
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, `JSON 应为单行，实际:\n${r.stdout}`);
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}

test('flow <function> --json：def-use 行与字段契约', () => {
  const r = runCli(['flow', project, 'main', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const body = json(r);
  assert.equal(body.schema_version, '1');
  assert.equal(body.command, 'flow');
  const data = body.data as Array<Record<string, unknown>>;
  assert.equal(data.length, 2);
  assert.deepEqual(data[0], {
    func_usr: 'c:@F@main#',
    var_usr: 'c:@F@main#@x',
    var_name: 'x',
    kind: 'def',
    file: '/src/a.c',
    line: 2,
    col: 3,
    stmt_kind: 'decl-init',
    base_var: null,
    field_text: null,
  });
  assert.equal(data[1]!.base_var, 'p');
  assert.equal(data[1]!.field_text, 'p->value');
});

test('flow --ndjson：每条一行且带 type=dataflow', () => {
  const r = runCli(['flow', project, 'main', '--ndjson']);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.type, 'dataflow');
});

test('flow 变量过滤与未知函数错误码', () => {
  const byVar = runCli(['flow', project, 'main', '--var', 'x', '--json']);
  assert.equal(byVar.status, 0, byVar.stderr);
  assert.equal((json(byVar) as { data: unknown[] }).data.length, 1);
  const missing = runCli(['flow', project, 'no_such_fn', '--json']);
  assert.equal(missing.status, 2);
  assert.equal((json(missing) as { error: { code: string } }).error.code, 'usage_error');
});

test('entries --json：入口点与来源/置信度', () => {
  const r = runCli(['entries', project, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const body = json(r);
  assert.equal(body.command, 'entries');
  const data = body.data as Array<Record<string, unknown>>;
  assert.equal(data.length, 2);
  assert.deepEqual(
    data.map((d) => [d.name, d.kind, d.source, d.confidence]),
    [
      ['main', 'process', 'main', 'high'],
      ['op_send', 'lib-api', 'op-table:g_ops', 'medium'],
    ],
  );
});

test('entries --kinds 过滤与非法类别 error', () => {
  const r = runCli(['entries', project, '--kinds', 'process', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((json(r) as { data: unknown[] }).data.length, 1);
  const bad = runCli(['entries', project, '--kinds', 'bogus', '--json']);
  assert.equal(bad.status, 2);
  assert.equal((json(bad) as { error: { code: string } }).error.code, 'usage_error');
});

test('reach --entries：从入口并集可达，外部占位入边不算可达', () => {
  const r = runCli(['reach', project, 'main', '--entries', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const body = json(r);
  const data = body.data as { functions: Array<{ name: string }>; edges: unknown[] };
  const names = data.functions.map((f) => f.name).sort();
  assert.deepEqual(names, ['helper', 'main', 'op_send']);
  const meta = body.meta as { entries: unknown[] };
  assert.equal(meta.entries.length, 2);
});
