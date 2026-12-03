/**
 * C-03 / C-06 持久化测试：data_flows 与 entry_points 必须完整往返，
 * 并能被 SQL 直接查询（下游 flow/entries 命令依赖）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { CodeGraph, DataFlow, EntryPoint, Symbol } from '@luoshu/core';
import { GraphStore, SCHEMA_VERSION } from '../src/store.js';

function sym(usr: string, name: string): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind: 'Function',
    file: '/src/a.c',
    line: 1,
    col: 1,
    endLine: 2,
    endCol: 2,
    linkage: 'external',
    isDefinition: true,
  };
}

const flowA: DataFlow = {
  funcUsr: 'c:@F@main#',
  varUsr: 'c:@F@main#@x',
  varName: 'x',
  kind: 'def',
  file: '/src/a.c',
  line: 10,
  col: 3,
  stmtKind: 'decl-init',
};
const flowB: DataFlow = {
  funcUsr: 'c:@F@main#',
  kind: 'read-field',
  file: '/src/a.c',
  line: 11,
  col: 5,
  baseVar: 'p',
  fieldText: 'p->value',
};
const entry: EntryPoint = {
  funcUsr: 'c:@F@main#',
  name: 'main',
  kind: 'process',
  source: 'main',
  confidence: 'high',
  file: '/src/a.c',
  line: 9,
};

function graph(): CodeGraph {
  return {
    symbols: { 'c:@F@main#': sym('c:@F@main#', 'main') },
    callEdges: [],
    inheritEdges: [],
    unresolvedCalls: [],
    paramBindings: [],
    dataFlows: [flowA, flowB],
    entryPoints: [entry],
    translationUnits: [],
    meta: {
      projectRoot: '/src',
      generatedAt: '2026-01-01T00:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
      edgeStats: {},
      symbolStats: { Function: 1 },
    },
  };
}

test('C-03：data_flows 往返且字段不丢（含 null 与字段路径）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoshu-df-'));
  try {
    const file = join(dir, 'g.db');
    new GraphStore(file).save(graph());
    const loaded = new GraphStore(file).load();
    // 未落库的可选字段读回为 undefined（对象键仍在），用 JSON 归一后比较语义值。
    assert.deepEqual(JSON.parse(JSON.stringify(loaded.dataFlows)), JSON.parse(JSON.stringify([flowA, flowB])));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-06：entry_points 往返，主键同 USR 时覆盖不重复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoshu-ep-'));
  try {
    const file = join(dir, 'g.db');
    new GraphStore(file).save(graph());
    const g2 = graph();
    g2.entryPoints = [{ ...entry, confidence: 'medium', source: 'op-table:g_ops', kind: 'lib-api' }];
    new GraphStore(file).save(g2);
    const loaded = new GraphStore(file).load();
    assert.equal(loaded.entryPoints?.length, 1);
    assert.equal(loaded.entryPoints![0]!.kind, 'lib-api');
    assert.equal(loaded.entryPoints![0]!.confidence, 'medium');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-03/C-06：两表可直接 SQL 查询（下游命令按列名读取）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoshu-sql-'));
  try {
    const file = join(dir, 'g.db');
    new GraphStore(file).save(graph());
    const db = new DatabaseSync(file);
    try {
      const rows = db
        .prepare('SELECT func_usr, kind, base_var, field_text FROM data_flows ORDER BY line')
        .all() as Array<Record<string, unknown>>;
      assert.equal(rows.length, 2);
      assert.equal(rows[1]!.base_var, 'p');
      assert.equal(rows[1]!.field_text, 'p->value');
      const e = db.prepare('SELECT name, kind FROM entry_points').all() as Array<Record<string, unknown>>;
      assert.deepEqual(
        e.map((r) => ({ name: r.name, kind: r.kind })),
        [{ name: 'main', kind: 'process' }],
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧库（无 data_flows/entry_points 表）load 降级为空数组且 schemaVersion 提示', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoshu-legacy-'));
  try {
    const file = join(dir, 'old.db');
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE symbols (usr TEXT PRIMARY KEY, name TEXT NOT NULL, qualified_name TEXT NOT NULL,
        kind TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL,
        end_line INTEGER NOT NULL, end_col INTEGER NOT NULL, linkage TEXT NOT NULL,
        mangled_name TEXT, is_definition INTEGER NOT NULL, parent_usr TEXT, template_args TEXT);
      CREATE TABLE call_edges (id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL,
        callee_usr TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL);
      CREATE TABLE inherit_edges (id INTEGER PRIMARY KEY AUTOINCREMENT, derived_usr TEXT NOT NULL,
        base_usr TEXT NOT NULL, access TEXT NOT NULL, is_virtual INTEGER);
      CREATE TABLE translation_units (file TEXT PRIMARY KEY, flags TEXT NOT NULL, status TEXT NOT NULL, note TEXT);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    db.close();
    const loaded = new GraphStore(file).load();
    assert.deepEqual(loaded.dataFlows, []);
    assert.deepEqual(loaded.entryPoints, []);
    assert.ok(loaded.meta.migrationHint, '旧库应有 migrationHint');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
