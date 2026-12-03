/**
 * C-09 批量导出（export --format ndjson）集成测试。
 *
 * 用 GraphStore 在临时目录构造最小图谱，不依赖 examples/demo 的 prebuilt 数据库：
 *   tsx --test packages/cli/test/export.test.ts
 *
 * 表清单与 schema_version 从生成的图谱库实时读取，因此 v2（无 points_to）与
 * v3（有 points_to / data_flows / entry_points）都能跑，不写死版本号。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { GraphStore } from '@luoshu/store';
import type { CodeGraph, Symbol } from '@luoshu/core';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const cliMain = join(repoRoot, 'packages/cli/src/main.ts');

const TABLE_MAP: Record<string, string> = {
  symbols: 'symbols',
  refs: 'call_edges',
  inherits: 'inherit_edges',
  tus: 'translation_units',
  unresolved: 'unresolved_calls',
  bindings: 'param_bindings',
  points_to: 'points_to',
  def_use: 'data_flows',
  entries: 'entry_points',
};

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
    linkage: 'external',
    isDefinition: !external,
    isExternal: external,
  };
}

let project: string;
let counts: Record<string, number> = {};
let absent: string[] = [];
let schemaVersion = 0;

before(() => {
  project = mkdtempSync(join(tmpdir(), 'luoshu-c09-'));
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
    unresolvedCalls: [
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
    ],
    paramBindings: [
      {
        callerUsr: 'c:@F@main#',
        calleeUsr: 'c:@F@init_engine',
        callSite: { file: '/src/main.c', line: 2, col: 3 },
        argIndex: 0,
        formalIndex: 0,
        mapping: 'positional',
      },
    ],
    translationUnits: [{ file: '/src/main.c', flags: [], status: 'ok' }],
    meta: {
      projectRoot: project,
      generatedAt: '2026-01-01T00:00:00.000Z',
      clangVersion: 'test-clang',
      edgeStats: { direct: 1, 'virtual-cha': 0, 'indirect-svf': 0 },
      symbolStats: { Function: 3 },
    },
  };
  const graphFile = join(project, '.luoshu', 'default.graph.db');
  new GraphStore(graphFile).save(graph);

  const db = new DatabaseSync(graphFile, { readOnly: true });
  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (t) => t.name,
    ),
  );
  for (const [logical, physical] of Object.entries(TABLE_MAP)) {
    if (!tables.has(physical)) {
      absent.push(logical);
      continue;
    }
    counts[logical] = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM "${physical}"`).get() as { c: number }).c,
    );
  }
  const versionRow = db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as
    | { value: string }
    | undefined;
  schemaVersion = versionRow ? Number(JSON.parse(versionRow.value)) : 1;
  db.close();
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

interface ExportRow {
  schema_version: number;
  table: string;
  row: Record<string, unknown>;
}

function parseRows(stdout: string): ExportRow[] {
  return stdout
    .trimEnd()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ExportRow);
}

function group(rows: ExportRow[]): Record<string, ExportRow[]> {
  const out: Record<string, ExportRow[]> = {};
  for (const r of rows) (out[r.table] ??= []).push(r);
  return out;
}

test('默认导出：现有表全部导出，行数与库内 count 逐表一致', () => {
  const r = runCli(['export', project]);
  assert.equal(r.status, 0);
  assert.equal(r.stderr.includes('[export] 完成:'), true);
  const rows = parseRows(r.stdout);
  const byTable = group(rows);
  const expectedTotal = Object.values(counts).reduce((a, b) => a + b, 0);
  assert.equal(rows.length, expectedTotal);
  for (const [t, n] of Object.entries(counts)) {
    assert.equal((byTable[t] ?? []).length, n, `表 ${t} 行数应为 ${n}`);
  }
  for (const row of rows) {
    assert.equal(row.schema_version, schemaVersion);
    assert.equal(typeof row.table, 'string');
    assert.equal(typeof row.row, 'object');
  }
  assert.equal(byTable.refs[0].row.callee_usr, 'c:@F@init_engine');
  assert.equal(byTable.refs[0].row.confidence, 'high');
  assert.equal(byTable.unresolved[0].row.reason, 'ptr-field');
  for (const t of absent) {
    assert.match(r.stderr, new RegExp(`跳过 ${t}`));
  }
});

test('--tables symbols：只导出指定表，行数与库内一致', () => {
  const r = runCli(['export', project, '--tables', 'symbols']);
  assert.equal(r.status, 0);
  const rows = parseRows(r.stdout);
  assert.equal(rows.length, counts.symbols);
  assert.deepEqual([...new Set(rows.map((x) => x.table))], ['symbols']);
  assert.match(r.stderr, new RegExp(`symbols（symbols）: ${counts.symbols} 行（库内 ${counts.symbols}）`));
});

test('--nodes 等价于只导出 symbols', () => {
  const r = runCli(['export', project, '--nodes']);
  assert.equal(r.status, 0);
  const rows = parseRows(r.stdout);
  assert.equal(rows.length, counts.symbols);
  assert.equal(rows.every((x) => x.table === 'symbols'), true);
});

test('--out 写文件：stdout 留空，文件内容为 NDJSON 且行数一致', () => {
  const outFile = join(project, 'out', 'graph.ndjson');
  const r = runCli(['export', project, '--out', outFile]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(existsSync(outFile), true);
  const fileRows = parseRows(readFileSync(outFile, 'utf8'));
  assert.equal(fileRows.length, Object.values(counts).reduce((a, b) => a + b, 0));
  assert.match(r.stderr, new RegExp(`输出 ${outFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('参数错误：不支持的格式 → exit 2', () => {
  const r = runCli(['export', project, '--format', 'csv']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /不支持的格式/);
  assert.equal(r.stdout, '');
});

test('参数错误：未知表名 → exit 2', () => {
  const r = runCli(['export', project, '--tables', 'nope']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /未知逻辑表: nope/);
});

test('运行时错误：图谱不存在 → exit 1', () => {
  const r = runCli(['export', join(project, 'nope')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未找到图谱/);
  assert.equal(r.stdout, '');
});
