// store 层测试：C-01/C-02/C-04/C-05 持久化、旧图谱只读降级、查询辅助。
// 命令：pnpm test（node:test + tsx）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { CallEdge, CodeGraph, Symbol } from '@luoshu/core';
import {
  GraphStore,
  SCHEMA_VERSION,
  pointsToStats,
  queryParamBindings,
  queryPointsTo,
  querySignature,
  queryTypedef,
  queryUnresolvedCalls,
  unresolvedStats,
} from '../src/store.js';

function tmpGraphFile(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'luoshu-store-'));
  return { dir, file: join(dir, 'test.graph.db') };
}

function sym(usr: string, name: string, kind: Symbol['kind'], parentUsr?: string): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind,
    file: '/src/test.c',
    line: 1,
    col: 1,
    endLine: 1,
    endCol: 2,
    linkage: 'external',
    isDefinition: true,
    parentUsr,
  };
}

/** 手工构造 schema v1 旧库：无 confidence 列、无 C-01/C-02 新表。 */
function createLegacyDb(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE symbols (
      usr TEXT PRIMARY KEY, name TEXT NOT NULL, qualified_name TEXT NOT NULL,
      kind TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL,
      end_line INTEGER NOT NULL, end_col INTEGER NOT NULL, linkage TEXT NOT NULL,
      mangled_name TEXT, is_definition INTEGER NOT NULL, is_implicit INTEGER,
      is_external INTEGER, is_template_instantiation INTEGER, from_macro INTEGER,
      type_text TEXT, is_const INTEGER, is_constexpr INTEGER, storage_class TEXT,
      signature TEXT, is_virtual INTEGER, is_pure_virtual INTEGER,
      is_static_method INTEGER, parent_usr TEXT, template_args TEXT
    );
    CREATE TABLE call_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL,
      callee_usr TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL,
      line INTEGER NOT NULL, col INTEGER NOT NULL, indirect_var TEXT,
      indirect_value TEXT, points_to_set TEXT
    );
    CREATE TABLE inherit_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, derived_usr TEXT NOT NULL,
      base_usr TEXT NOT NULL, access TEXT NOT NULL, is_virtual INTEGER
    );
    CREATE TABLE translation_units (
      file TEXT PRIMARY KEY, flags TEXT NOT NULL, status TEXT NOT NULL, note TEXT
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare(
    `INSERT INTO symbols (usr,name,qualified_name,kind,file,line,col,end_line,end_col,linkage,is_definition,parent_usr)
     VALUES ('c:@F@old','old','old','Function','/src/old.c',1,1,3,2,'external',1,NULL)`,
  ).run();
  db.prepare(
    `INSERT INTO call_edges (caller_usr,callee_usr,kind,file,line,col) VALUES ('c:@F@old','c:@F@old','direct','/src/old.c',2,3)`,
  ).run();
  db.prepare(`INSERT INTO translation_units (file,flags,status) VALUES ('/src/old.c','[]','ok')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('projectRoot','"/src"')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('edgeStats','{"direct":1,"virtual-cha":0,"indirect-svf":0}')`).run();
  db.close();
}

/** 手工构造 schema v2 旧库：有 C-01/C-02 表与 confidence，但没有 points_to 表与 C-05 列。 */
function createLegacyV2Db(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE symbols (
      usr TEXT PRIMARY KEY, name TEXT NOT NULL, qualified_name TEXT NOT NULL,
      kind TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL,
      end_line INTEGER NOT NULL, end_col INTEGER NOT NULL, linkage TEXT NOT NULL,
      mangled_name TEXT, is_definition INTEGER NOT NULL, is_implicit INTEGER,
      is_external INTEGER, is_template_instantiation INTEGER, from_macro INTEGER,
      type_text TEXT, is_const INTEGER, is_constexpr INTEGER, storage_class TEXT,
      signature TEXT, is_virtual INTEGER, is_pure_virtual INTEGER,
      is_static_method INTEGER, parent_usr TEXT, template_args TEXT
    );
    CREATE TABLE call_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL,
      callee_usr TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL,
      line INTEGER NOT NULL, col INTEGER NOT NULL, indirect_var TEXT,
      indirect_value TEXT, points_to_set TEXT, confidence TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE inherit_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, derived_usr TEXT NOT NULL,
      base_usr TEXT NOT NULL, access TEXT NOT NULL, is_virtual INTEGER
    );
    CREATE TABLE translation_units (
      file TEXT PRIMARY KEY, flags TEXT NOT NULL, status TEXT NOT NULL, note TEXT
    );
    CREATE TABLE unresolved_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site_file TEXT NOT NULL, site_line INTEGER NOT NULL,
      site_col INTEGER NOT NULL, caller_usr TEXT, callee_raw TEXT, reason TEXT NOT NULL,
      tu_file TEXT, confidence TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE param_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL, callee_usr TEXT NOT NULL,
      call_file TEXT NOT NULL, call_line INTEGER NOT NULL, call_col INTEGER NOT NULL,
      arg_index INTEGER NOT NULL, arg_expr TEXT, formal_usr TEXT, formal_index INTEGER,
      mapping TEXT NOT NULL
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare(
    `INSERT INTO symbols (usr,name,qualified_name,kind,file,line,col,end_line,end_col,linkage,is_definition,parent_usr)
     VALUES ('c:@F@old','old','old','Function','/src/old.c',1,1,3,2,'external',1,NULL)`,
  ).run();
  db.prepare(
    `INSERT INTO call_edges (caller_usr,callee_usr,kind,file,line,col,confidence) VALUES ('c:@F@old','c:@F@old','direct','/src/old.c',2,3,'high')`,
  ).run();
  db.prepare(`INSERT INTO translation_units (file,flags,status) VALUES ('/src/old.c','[]','ok')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('projectRoot','"/src"')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('schemaVersion','2')`).run();
  db.close();
}

/** 手工构造 schema v3 旧库：有 points_to 表（C-04 起点），但没有卡14 的 data_flows/entry_points 表。 */
function createLegacyV3Db(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE symbols (
      usr TEXT PRIMARY KEY, name TEXT NOT NULL, qualified_name TEXT NOT NULL,
      kind TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL,
      end_line INTEGER NOT NULL, end_col INTEGER NOT NULL, linkage TEXT NOT NULL,
      mangled_name TEXT, is_definition INTEGER NOT NULL, is_implicit INTEGER,
      is_external INTEGER, is_template_instantiation INTEGER, from_macro INTEGER,
      type_text TEXT, is_const INTEGER, is_constexpr INTEGER, storage_class TEXT,
      signature TEXT, is_virtual INTEGER, is_pure_virtual INTEGER,
      is_static_method INTEGER, parent_usr TEXT, template_args TEXT
    );
    CREATE TABLE call_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL,
      callee_usr TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL,
      line INTEGER NOT NULL, col INTEGER NOT NULL, indirect_var TEXT,
      indirect_value TEXT, points_to_set TEXT, confidence TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE inherit_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, derived_usr TEXT NOT NULL,
      base_usr TEXT NOT NULL, access TEXT NOT NULL, is_virtual INTEGER
    );
    CREATE TABLE translation_units (
      file TEXT PRIMARY KEY, flags TEXT NOT NULL, status TEXT NOT NULL, note TEXT
    );
    CREATE TABLE unresolved_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site_file TEXT NOT NULL, site_line INTEGER NOT NULL,
      site_col INTEGER NOT NULL, caller_usr TEXT, callee_raw TEXT, reason TEXT NOT NULL,
      tu_file TEXT, confidence TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE param_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caller_usr TEXT NOT NULL, callee_usr TEXT NOT NULL,
      call_file TEXT NOT NULL, call_line INTEGER NOT NULL, call_col INTEGER NOT NULL,
      arg_index INTEGER NOT NULL, arg_expr TEXT, formal_usr TEXT, formal_index INTEGER,
      mapping TEXT NOT NULL
    );
    CREATE TABLE points_to (
      id INTEGER PRIMARY KEY AUTOINCREMENT, edge_id INTEGER, caller_usr TEXT, var_usr TEXT,
      field_path TEXT, pts_json TEXT NOT NULL, context TEXT, tu_file TEXT, unresolved INTEGER DEFAULT 0
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare(
    `INSERT INTO symbols (usr,name,qualified_name,kind,file,line,col,end_line,end_col,linkage,is_definition,parent_usr)
     VALUES ('c:@F@old','old','old','Function','/src/old.c',1,1,3,2,'external',1,NULL)`,
  ).run();
  db.prepare(
    `INSERT INTO call_edges (caller_usr,callee_usr,kind,file,line,col,confidence) VALUES ('c:@F@old','c:@F@old','direct','/src/old.c',2,3,'high')`,
  ).run();
  db.prepare(`INSERT INTO translation_units (file,flags,status) VALUES ('/src/old.c','[]','ok')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('projectRoot','"/src"')`).run();
  db.prepare(`INSERT INTO meta (key,value) VALUES ('schemaVersion','3')`).run();
  db.close();
}

function v3Graph(): CodeGraph {
  const caller = sym('c:@F@caller', 'caller', 'Function');
  const callee = {
    ...sym('c:@F@callee', 'callee', 'Function'),
    signatureInfo: { params: [{ type: 'int', name: 'x' }], variadic: false },
    templateArgs: ['int'],
  };
  const param = sym('c:@F@callee#x', 'x', 'Parameter', callee.usr);
  const cbTypedef = {
    ...sym('c:demo@T@cb', 'cb', 'Typedef'),
    typedefChain: ['cb', 'void (*)(int)'],
    underlyingType: 'void (*)(int)',
  };
  const table = {
    ...sym('var:table', 'table', 'Variable'),
    pointsToSet: [callee.usr],
  };
  const edge: CallEdge = {
    callerUsr: caller.usr,
    calleeUsr: callee.usr,
    kind: 'direct',
    callSite: { file: '/src/test.c', line: 5, col: 3 },
    confidence: 'high',
    pointsToSet: [callee.usr],
  };
  return {
    symbols: {
      [caller.usr]: caller,
      [callee.usr]: callee,
      [param.usr]: param,
      [cbTypedef.usr]: cbTypedef,
      [table.usr]: table,
    },
    callEdges: [edge],
    inheritEdges: [],
    unresolvedCalls: [
      {
        siteFile: '/src/test.c',
        siteLine: 6,
        siteCol: 3,
        callerUsr: caller.usr,
        calleeRaw: 'cb',
        reason: 'ptr-field',
        tuFile: '/src/test.c',
        confidence: 'none',
      },
    ],
    paramBindings: [
      {
        callerUsr: caller.usr,
        calleeUsr: callee.usr,
        callSite: { file: '/src/test.c', line: 5, col: 3 },
        argIndex: 0,
        argExpr: 'v',
        formalUsr: param.usr,
        formalIndex: 0,
        mapping: 'positional',
      },
    ],
    translationUnits: [{ file: '/src/test.c', flags: ['-std=c11'], status: 'ok' }],
    meta: {
      projectRoot: '/src',
      generatedAt: '2027-01-01T00:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
      edgeStats: { direct: 1, 'virtual-cha': 0, 'indirect-svf': 0 },
      symbolStats: { Function: 2, Parameter: 1 },
    },
  };
}

test('旧图谱（v1）：只读可加载，新数据为空且给出迁移提示', () => {
  const { dir, file } = tmpGraphFile();
  try {
    createLegacyDb(file);
    const graph = new GraphStore(file).load();
    assert.equal(graph.symbols['c:@F@old']?.name, 'old');
    assert.equal(graph.callEdges.length, 1);
    // 旧库无 confidence 列：回退 none，不崩溃
    assert.equal(graph.callEdges[0].confidence, 'none');
    assert.deepEqual(graph.unresolvedCalls, []);
    assert.deepEqual(graph.paramBindings, []);
    // C-03/C-04/C-05/C-06 新数据：表缺失时按空数组降级，查询入口不崩溃
    assert.deepEqual(graph.pointsTo, []);
    assert.deepEqual(graph.dataFlows, []);
    assert.deepEqual(graph.entryPoints, []);
    assert.deepEqual(queryPointsTo(graph), []);
    assert.equal(graph.meta.schemaVersion, undefined);
    assert.match(graph.meta.migrationHint ?? '', /重新运行 index/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧图谱（v2）：C-01~C-06 数据为空，schemaVersion 早于当前版本给迁移提示', () => {
  const { dir, file } = tmpGraphFile();
  try {
    createLegacyV2Db(file);
    const graph = new GraphStore(file).load();
    assert.equal(graph.symbols['c:@F@old']?.name, 'old');
    assert.equal(graph.callEdges[0].confidence, 'high');
    assert.deepEqual(graph.pointsTo, []);
    assert.equal(graph.meta.schemaVersion, 2);
    assert.match(
      graph.meta.migrationHint ?? '',
      new RegExp(`早于 ${SCHEMA_VERSION}`),
      '旧库提示应指出 schemaVersion 早于当前版本',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧图谱（v3）：C-04/C-05 数据为空，schemaVersion<4 给迁移提示', () => {
  const { dir, file } = tmpGraphFile();
  try {
    createLegacyV3Db(file);
    const graph = new GraphStore(file).load();
    assert.equal(graph.symbols['c:@F@old']?.name, 'old');
    assert.equal(graph.callEdges[0].confidence, 'high');
    assert.deepEqual(graph.pointsTo, []);
    assert.deepEqual(graph.dataFlows, []);
    assert.deepEqual(graph.entryPoints, []);
    assert.equal(graph.meta.schemaVersion, 3);
    assert.match(
      graph.meta.migrationHint ?? '',
      new RegExp(`早于 ${SCHEMA_VERSION}`),
      'v3 旧库提示应指出 schemaVersion 早于当前版本',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3 图谱：C-01/C-02/C-04/C-05 数据可完整往返', () => {
  const { dir, file } = tmpGraphFile();
  try {
    const store = new GraphStore(file);
    store.save(v3Graph());
    const loaded = store.load();
    assert.equal(loaded.meta.schemaVersion, SCHEMA_VERSION);
    assert.equal(loaded.meta.migrationHint, undefined);
    assert.equal(loaded.callEdges[0].confidence, 'high');
    assert.deepEqual(loaded.callEdges[0].pointsToSet, ['c:@F@callee']);
    assert.equal(loaded.unresolvedCalls.length, 1);
    assert.equal(loaded.unresolvedCalls[0].reason, 'ptr-field');
    assert.equal(loaded.unresolvedCalls[0].siteLine, 6);
    assert.equal(loaded.paramBindings.length, 1);
    assert.equal(loaded.paramBindings[0].argExpr, 'v');
    assert.equal(loaded.paramBindings[0].formalUsr, 'c:@F@callee#x');
    assert.equal(loaded.paramBindings[0].mapping, 'positional');
    // C-05：typedef 链与函数签名
    const cb = loaded.symbols['c:demo@T@cb'];
    assert.deepEqual(cb.typedefChain, ['cb', 'void (*)(int)']);
    assert.equal(cb.underlyingType, 'void (*)(int)');
    assert.deepEqual(loaded.symbols['c:@F@callee'].signatureInfo, {
      params: [{ type: 'int', name: 'x' }],
      variadic: false,
    });
    // C-05：模板参数落库可查（SQL 直查，避免只靠内存对象自证）
    assert.deepEqual(loaded.symbols['c:@F@callee'].templateArgs, ['int']);
    const rawDb = new DatabaseSync(file, { readOnly: true });
    try {
      const row = rawDb
        .prepare('SELECT template_args FROM symbols WHERE usr = ?')
        .get('c:@F@callee') as { template_args?: string } | undefined;
      assert.equal(row?.template_args, '["int"]');
    } finally {
      rawDb.close();
    }
    // C-04：points_to 派生行（边一行 + 符号初始化一行）
    assert.equal(loaded.pointsTo?.length, 2);
    assert.deepEqual(queryPointsTo(loaded, { varUsr: 'var:table' }), [
      {
        callerUsr: undefined,
        varUsr: 'var:table',
        fieldPath: undefined,
        pointsToSet: ['c:@F@callee'],
        context: 'init',
        tuFile: '/src/test.c',
        unresolved: false,
      },
    ]);
    assert.deepEqual(pointsToStats(loaded), {
      total: 2,
      resolved: 2,
      unresolved: 0,
      byContext: { direct: 1, init: 1 },
    });
    assert.deepEqual(queryTypedef(loaded, 'c:demo@T@cb'), {
      underlyingType: 'void (*)(int)',
      chain: ['cb', 'void (*)(int)'],
    });
    assert.equal(queryTypedef(loaded, 'c:@F@caller'), undefined);
    assert.deepEqual(querySignature(loaded, 'c:@F@callee'), {
      params: [{ type: 'int', name: 'x' }],
      variadic: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('查询辅助：未解析点/绑定可按原因、文件、调用方过滤', () => {
  const graph = v3Graph();
  assert.equal(queryUnresolvedCalls(graph, { reason: 'ptr-field' }).length, 1);
  assert.equal(queryUnresolvedCalls(graph, { reason: 'svf-unmatched' }).length, 0);
  assert.equal(queryUnresolvedCalls(graph, { file: '/src/test.c' }).length, 1);
  assert.equal(queryUnresolvedCalls(graph, { callerUsr: 'c:@F@caller' }).length, 1);
  assert.equal(queryUnresolvedCalls(graph, { callerUsr: 'c:@F@other' }).length, 0);
  assert.deepEqual(unresolvedStats(graph), { total: 1, byReason: { 'ptr-field': 1 } });

  assert.equal(queryParamBindings(graph, { callerUsr: 'c:@F@caller' }).length, 1);
  assert.equal(queryParamBindings(graph, { calleeUsr: 'c:@F@callee' }).length, 1);
  assert.equal(queryParamBindings(graph, { formalUsr: 'c:@F@callee#x' }).length, 1);
  assert.equal(queryParamBindings(graph, { calleeUsr: 'c:@F@ghost' }).length, 0);
});
