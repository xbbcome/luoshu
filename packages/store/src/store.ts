import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CallEdge,
  CodeGraph,
  DataFlow,
  EntryPoint,
  InheritEdge,
  ParamBinding,
  PointToRow,
  Symbol,
  TranslationUnit,
  UnresolvedCall,
  UnresolvedReason,
} from '@luoshu/core';

/**
 * 当前 store 的 schema 版本（v4：v3 的 C-01/C-02/C-04/C-05 + 卡14 并入的 C-03/C-06；
 * 打开 v1/v2/v3 旧图谱时只读降级并给出迁移提示）。
 */
export const SCHEMA_VERSION = 4;

/**
 * 图存储：SQLite 持久化。
 * 使用 Node 22 内置的 node:sqlite（同步 API，零原生依赖），
 * 与 GraphStore 的同步接口天然匹配。
 * 每个项目索引保存为单个 .graph.db 文件。
 */
export interface StorePaths {
  /** 图谱主文件（SQLite 数据库） */
  graphFile: string;
}

/** 布尔 -> 整数（node:sqlite 不直接接受 boolean 绑定） */
function ib(v: boolean | undefined | null): number | null {
  return v === undefined || v === null ? null : v ? 1 : 0;
}

/** 整数 -> 布尔（可空） */
function bi(v: number | null | undefined): boolean | undefined {
  return v === null || v === undefined ? undefined : v === 1;
}

/** 可空 JSON 字段编码 */
function json(v: unknown): string | null {
  return v === undefined || v === null ? null : JSON.stringify(v);
}

/** 可空 JSON 字段解码 */
function unjson<T>(v: string | null | undefined): T | undefined {
  return v === null || v === undefined ? undefined : (JSON.parse(v) as T);
}

/** 建表 DDL（先 DROP 后 CREATE，配合事务实现原子覆盖重写） */
const SCHEMA = `
DROP TABLE IF EXISTS symbols;
CREATE TABLE symbols (
  usr                       TEXT PRIMARY KEY,
  name                      TEXT NOT NULL,
  qualified_name            TEXT NOT NULL,
  kind                      TEXT NOT NULL,
  file                      TEXT NOT NULL,
  line                      INTEGER NOT NULL,
  col                       INTEGER NOT NULL,
  end_line                  INTEGER NOT NULL,
  end_col                   INTEGER NOT NULL,
  linkage                   TEXT NOT NULL,
  mangled_name              TEXT,
  is_definition             INTEGER NOT NULL,
  is_implicit               INTEGER,
  is_external               INTEGER,
  is_template_instantiation INTEGER,
  from_macro                INTEGER,
  type_text                 TEXT,
  is_const                  INTEGER,
  is_constexpr              INTEGER,
  storage_class             TEXT,
  signature                 TEXT,
  is_virtual                INTEGER,
  is_pure_virtual           INTEGER,
  is_static_method          INTEGER,
  parent_usr                TEXT,
  template_args             TEXT,
  points_to_set             TEXT,
  underlying_type           TEXT,
  typedef_chain             TEXT,
  signature_info            TEXT
);
CREATE INDEX IF NOT EXISTS idx_symbols_name    ON symbols (name);
CREATE INDEX IF NOT EXISTS idx_symbols_kind    ON symbols (kind);
CREATE INDEX IF NOT EXISTS idx_symbols_mangled ON symbols (mangled_name);
CREATE INDEX IF NOT EXISTS idx_symbols_parent  ON symbols (parent_usr);

DROP TABLE IF EXISTS call_edges;
CREATE TABLE call_edges (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  caller_usr    TEXT NOT NULL,
  callee_usr    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  file          TEXT NOT NULL,
  line          INTEGER NOT NULL,
  col           INTEGER NOT NULL,
  indirect_var  TEXT,
  indirect_value TEXT,
  points_to_set TEXT,
  confidence    TEXT NOT NULL DEFAULT 'none'
);
CREATE INDEX IF NOT EXISTS idx_call_edges_caller ON call_edges (caller_usr);
CREATE INDEX IF NOT EXISTS idx_call_edges_callee ON call_edges (callee_usr);
CREATE INDEX IF NOT EXISTS idx_call_edges_kind   ON call_edges (kind);

DROP TABLE IF EXISTS unresolved_calls;
CREATE TABLE unresolved_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  site_file     TEXT NOT NULL,
  site_line     INTEGER NOT NULL,
  site_col      INTEGER NOT NULL,
  caller_usr    TEXT,
  callee_raw    TEXT,
  reason        TEXT NOT NULL,
  tu_file       TEXT,
  confidence    TEXT NOT NULL DEFAULT 'none'
);
CREATE INDEX IF NOT EXISTS idx_unresolved_site   ON unresolved_calls (site_file, site_line);
CREATE INDEX IF NOT EXISTS idx_unresolved_reason ON unresolved_calls (reason);
CREATE INDEX IF NOT EXISTS idx_unresolved_caller ON unresolved_calls (caller_usr);

DROP TABLE IF EXISTS param_bindings;
CREATE TABLE param_bindings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  caller_usr    TEXT NOT NULL,
  callee_usr    TEXT NOT NULL,
  call_file     TEXT NOT NULL,
  call_line     INTEGER NOT NULL,
  call_col      INTEGER NOT NULL,
  arg_index     INTEGER NOT NULL,
  arg_expr      TEXT,
  formal_usr    TEXT,
  formal_index  INTEGER,
  mapping       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_param_bindings_call   ON param_bindings (caller_usr, callee_usr);
CREATE INDEX IF NOT EXISTS idx_param_bindings_formal ON param_bindings (formal_usr);
CREATE INDEX IF NOT EXISTS idx_param_bindings_callee ON param_bindings (callee_usr);

DROP TABLE IF EXISTS points_to;
CREATE TABLE points_to (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  edge_id     INTEGER,
  caller_usr  TEXT,
  var_usr     TEXT,
  field_path  TEXT,
  pts_json    TEXT NOT NULL,
  context     TEXT,
  tu_file     TEXT,
  unresolved  INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_points_to_call ON points_to (caller_usr);
CREATE INDEX IF NOT EXISTS idx_points_to_var  ON points_to (var_usr);

DROP TABLE IF EXISTS data_flows;
CREATE TABLE data_flows (
  func_usr    TEXT NOT NULL,
  var_usr     TEXT,
  var_name    TEXT,
  kind        TEXT NOT NULL,
  file        TEXT NOT NULL,
  line        INTEGER NOT NULL,
  col         INTEGER NOT NULL,
  stmt_kind   TEXT,
  base_var    TEXT,
  field_text  TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_flows_func ON data_flows (func_usr);
CREATE INDEX IF NOT EXISTS idx_data_flows_var  ON data_flows (var_usr);
CREATE INDEX IF NOT EXISTS idx_data_flows_name ON data_flows (var_name);

DROP TABLE IF EXISTS entry_points;
CREATE TABLE entry_points (
  func_usr    TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  source      TEXT NOT NULL,
  confidence  TEXT NOT NULL,
  file        TEXT,
  line        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_entry_points_kind ON entry_points (kind);

DROP TABLE IF EXISTS inherit_edges;
CREATE TABLE inherit_edges (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  derived_usr TEXT NOT NULL,
  base_usr    TEXT NOT NULL,
  access      TEXT NOT NULL,
  is_virtual  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_inherit_derived ON inherit_edges (derived_usr);
CREATE INDEX IF NOT EXISTS idx_inherit_base    ON inherit_edges (base_usr);

DROP TABLE IF EXISTS translation_units;
CREATE TABLE translation_units (
  file   TEXT PRIMARY KEY,
  flags  TEXT NOT NULL,
  status TEXT NOT NULL,
  note   TEXT
);

DROP TABLE IF EXISTS meta;
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export class GraphStore {
  constructor(public readonly graphFile: string) {}

  save(graph: CodeGraph): void {
    mkdirSync(dirname(this.graphFile), { recursive: true });
    const db = new DatabaseSync(this.graphFile);
    try {
      // DDL 在 SQLite 中也是事务性的，整个重写原子完成。
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(SCHEMA);
        this.writeSymbols(db, graph.symbols);
        this.writeCallEdges(db, graph.callEdges);
        this.writeInheritEdges(db, graph.inheritEdges);
        this.writeTranslationUnits(db, graph.translationUnits);
        this.writeUnresolvedCalls(db, graph.unresolvedCalls ?? []);
        this.writeParamBindings(db, graph.paramBindings ?? []);
        this.writePointsTo(db, graph);
        this.writeDataFlows(db, graph.dataFlows ?? []);
        this.writeEntryPoints(db, graph.entryPoints ?? []);
        this.writeMeta(db, graph.meta);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    } finally {
      db.close();
    }
  }

  load(): CodeGraph {
    const db = new DatabaseSync(this.graphFile, { readOnly: true });
    try {
      return this.readAll(db);
    } finally {
      db.close();
    }
  }

  exists(): boolean {
    try {
      const db = new DatabaseSync(this.graphFile, { readOnly: true });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  // ---- 写入 ----

  private writeSymbols(db: DatabaseSync, symbols: Record<string, Symbol>): void {
    const stmt = db.prepare(`
      INSERT INTO symbols (
        usr, name, qualified_name, kind, file, line, col, end_line, end_col,
        linkage, mangled_name, is_definition, is_implicit, is_external,
        is_template_instantiation, from_macro, type_text, is_const, is_constexpr,
        storage_class, signature, is_virtual, is_pure_virtual, is_static_method,
        parent_usr, template_args, points_to_set, underlying_type, typedef_chain,
        signature_info
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of Object.values(symbols)) {
      stmt.run(
        s.usr,
        s.name,
        s.qualifiedName,
        s.kind,
        s.file,
        s.line,
        s.col,
        s.endLine,
        s.endCol,
        s.linkage,
        s.mangledName ?? null,
        s.isDefinition ? 1 : 0,
        ib(s.isImplicit),
        ib(s.isExternal),
        ib(s.isTemplateInstantiation),
        ib(s.fromMacro),
        s.typeText ?? null,
        ib(s.isConst),
        ib(s.isConstexpr),
        s.storageClass ?? null,
        s.signature ?? null,
        ib(s.isVirtual),
        ib(s.isPureVirtual),
        ib(s.isStaticMethod),
        s.parentUsr ?? null,
        json(s.templateArgs),
        json(s.pointsToSet),
        s.underlyingType ?? null,
        json(s.typedefChain),
        json(s.signatureInfo),
      );
    }
  }

  private writeCallEdges(db: DatabaseSync, edges: CallEdge[]): void {
    const stmt = db.prepare(`
      INSERT INTO call_edges (
        caller_usr, callee_usr, kind, file, line, col,
        indirect_var, indirect_value, points_to_set, confidence
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const e of edges) {
      const pts = e.pointsToSet ?? e.indirectVia?.pointsToSet ?? [];
      stmt.run(
        e.callerUsr,
        e.calleeUsr,
        e.kind,
        e.callSite.file,
        e.callSite.line,
        e.callSite.col,
        e.indirectVia?.var ?? null,
        e.indirectVia?.value ?? null,
        JSON.stringify(pts),
        e.confidence ?? 'none',
      );
    }
  }

  private writeUnresolvedCalls(db: DatabaseSync, calls: UnresolvedCall[]): void {
    const stmt = db.prepare(`
      INSERT INTO unresolved_calls (
        site_file, site_line, site_col, caller_usr, callee_raw, reason, tu_file, confidence
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of calls) {
      stmt.run(
        c.siteFile,
        c.siteLine,
        c.siteCol,
        c.callerUsr ?? null,
        c.calleeRaw ?? null,
        c.reason,
        c.tuFile ?? null,
        c.confidence ?? 'none',
      );
    }
  }

  private writeParamBindings(db: DatabaseSync, bindings: ParamBinding[]): void {
    const stmt = db.prepare(`
      INSERT INTO param_bindings (
        caller_usr, callee_usr, call_file, call_line, call_col,
        arg_index, arg_expr, formal_usr, formal_index, mapping
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const b of bindings) {
      stmt.run(
        b.callerUsr,
        b.calleeUsr,
        b.callSite.file,
        b.callSite.line,
        b.callSite.col,
        b.argIndex,
        b.argExpr ?? null,
        b.formalUsr ?? null,
        b.formalIndex ?? null,
        b.mapping,
      );
    }
  }

  /**
   * 写指针指向集（C-04）：
   * - 每条调用边一行（有候选写集合、没有的写空集并标 unresolved=1，不静默丢弃）；
   * - 每个候选变量（Symbol.pointsToSet）一行，context='init'。
   */
  private writePointsTo(db: DatabaseSync, graph: CodeGraph): void {
    const stmt = db.prepare(`
      INSERT INTO points_to (edge_id, caller_usr, var_usr, field_path, pts_json, context, tu_file, unresolved)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of derivePointsTo(graph)) {
      stmt.run(
        null,
        row.callerUsr ?? null,
        row.varUsr ?? null,
        row.fieldPath ?? null,
        JSON.stringify(row.pointsToSet),
        row.context,
        row.tuFile ?? null,
        row.unresolved ? 1 : 0,
      );
    }
  }

  private writeDataFlows(db: DatabaseSync, rows: DataFlow[]): void {
    const stmt = db.prepare(`
      INSERT INTO data_flows (
        func_usr, var_usr, var_name, kind, file, line, col, stmt_kind, base_var, field_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      stmt.run(
        r.funcUsr,
        r.varUsr ?? null,
        r.varName ?? null,
        r.kind,
        r.file,
        r.line,
        r.col,
        r.stmtKind ?? null,
        r.baseVar ?? null,
        r.fieldText ?? null,
      );
    }
  }

  private writeEntryPoints(db: DatabaseSync, rows: EntryPoint[]): void {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO entry_points (func_usr, name, kind, source, confidence, file, line)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const e of rows) {
      stmt.run(e.funcUsr, e.name, e.kind, e.source, e.confidence, e.file ?? null, e.line ?? null);
    }
  }

  private writeInheritEdges(db: DatabaseSync, edges: InheritEdge[]): void {    const stmt = db.prepare(`
      INSERT INTO inherit_edges (derived_usr, base_usr, access, is_virtual)
      VALUES (?, ?, ?, ?)
    `);
    for (const e of edges) {
      stmt.run(e.derivedUsr, e.baseUsr, e.access, ib(e.isVirtual));
    }
  }

  private writeTranslationUnits(db: DatabaseSync, tus: TranslationUnit[]): void {
    const stmt = db.prepare(`
      INSERT INTO translation_units (file, flags, status, note)
      VALUES (?, ?, ?, ?)
    `);
    for (const tu of tus) {
      stmt.run(tu.file, JSON.stringify(tu.flags), tu.status, tu.note ?? null);
    }
  }

  private writeMeta(
    db: DatabaseSync,
    meta: CodeGraph['meta'],
  ): void {
    const stmt = db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`);
    const put = (k: string, v: unknown) => {
      if (v !== undefined && v !== null) stmt.run(k, JSON.stringify(v));
    };
    put('projectRoot', meta.projectRoot);
    put('generatedAt', meta.generatedAt);
    put('clangVersion', meta.clangVersion);
    put('svfVersion', meta.svfVersion);
    put('schemaVersion', meta.schemaVersion ?? SCHEMA_VERSION);
    put('edgeStats', meta.edgeStats);
    put('symbolStats', meta.symbolStats);
  }

  // ---- 读取 ----

  private readAll(db: DatabaseSync): CodeGraph {
    const symbols: Record<string, Symbol> = {};
    for (const row of db.prepare(`SELECT * FROM symbols`).all() as unknown as SymbolRow[]) {
      symbols[row.usr] = rowToSymbol(row);
    }

    const callEdges = (
      db.prepare(`SELECT * FROM call_edges ORDER BY id`).all() as unknown as CallEdgeRow[]
    ).map(rowToCallEdge);
    const inheritEdges = (
      db.prepare(`SELECT * FROM inherit_edges ORDER BY id`).all() as unknown as InheritEdgeRow[]
    ).map(rowToInheritEdge);
    const translationUnits = (
      db.prepare(`SELECT * FROM translation_units`).all() as unknown as TranslationUnitRow[]
    ).map(rowToTranslationUnit);

    // 旧版图谱没有 C-01/C-02 的表：只读降级为空集合，不因缺表崩溃。
    const hasUnresolved = tableExists(db, 'unresolved_calls');
    const unresolvedCalls = hasUnresolved
      ? (db.prepare(`SELECT * FROM unresolved_calls ORDER BY id`).all() as unknown as UnresolvedCallRow[]).map(
          rowToUnresolvedCall,
        )
      : [];
    const hasParamBindings = tableExists(db, 'param_bindings');
    const paramBindings = hasParamBindings
      ? (db.prepare(`SELECT * FROM param_bindings ORDER BY id`).all() as unknown as ParamBindingRow[]).map(
          rowToParamBinding,
        )
      : [];
    const hasPointsTo = tableExists(db, 'points_to');
    const pointsTo = hasPointsTo
      ? (db.prepare(`SELECT * FROM points_to ORDER BY id`).all() as unknown as PointsToRow[]).map(rowToPointTo)
      : [];
    const hasDataFlows = tableExists(db, 'data_flows');
    const dataFlows = hasDataFlows
      ? (db.prepare(`SELECT * FROM data_flows`).all() as unknown as DataFlowRow[]).map(rowToDataFlow)
      : [];
    const hasEntryPoints = tableExists(db, 'entry_points');
    const entryPoints = hasEntryPoints
      ? (db.prepare(`SELECT * FROM entry_points`).all() as unknown as EntryPointRow[]).map(rowToEntryPoint)
      : [];

    const metaRaw: Record<string, string> = {};
    for (const r of db.prepare(`SELECT * FROM meta`).all() as unknown as MetaRow[]) {
      metaRaw[r.key] = r.value;
    }
    const storedVersion = unjson<number>(metaRaw.schemaVersion);
    const migrationHint =
      storedVersion === undefined
        ? `图谱 schemaVersion 缺失或早于 ${SCHEMA_VERSION}（旧版图谱）：C-01/C-02/C-03/C-04/C-05/C-06 新数据为空，只读降级；请重新运行 index 生成新图谱。`
        : storedVersion < SCHEMA_VERSION
          ? `图谱 schemaVersion=${storedVersion} 早于 ${SCHEMA_VERSION}：新数据为空，建议重新运行 index。`
          : undefined;

    return {
      symbols,
      callEdges,
      inheritEdges,
      unresolvedCalls,
      paramBindings,
      pointsTo,
      dataFlows,
      entryPoints,
      translationUnits,
      meta: {
        projectRoot: unjson<string>(metaRaw.projectRoot) ?? '',
        generatedAt: unjson<string>(metaRaw.generatedAt) ?? '',
        clangVersion: unjson<string>(metaRaw.clangVersion),
        svfVersion: unjson<string>(metaRaw.svfVersion),
        schemaVersion: storedVersion,
        migrationHint,
        edgeStats: unjson<CodeGraph['meta']['edgeStats']>(metaRaw.edgeStats) ?? {
          direct: 0,
          'virtual-cha': 0,
          'indirect-svf': 0,
        },
        symbolStats: unjson<Record<string, number>>(metaRaw.symbolStats) ?? {},
      },
    };
  }
}

/**
 * 从图谱内存数据派生 points_to 记录（C-04）：
 * - 每条调用边一行：有候选写集合，没有的写空集；非 direct 边无候选时标 unresolved；
 * - 每个带 pointsToSet 的符号一行（context='init'）。
 */
function derivePointsTo(graph: CodeGraph): PointToRow[] {
  const rows: PointToRow[] = [];
  for (const e of graph.callEdges) {
    const pts = e.pointsToSet ?? e.indirectVia?.pointsToSet ?? [];
    rows.push({
      callerUsr: e.callerUsr,
      pointsToSet: pts,
      context: e.kind,
      tuFile: e.callSite.file || undefined,
      unresolved: pts.length === 0,
    });
  }
  for (const s of Object.values(graph.symbols)) {
    if (!s.pointsToSet || s.pointsToSet.length === 0) continue;
    rows.push({
      varUsr: s.usr,
      pointsToSet: s.pointsToSet,
      context: 'init',
      tuFile: s.file,
      unresolved: false,
    });
  }
  return rows;
}

/** 旧库兼容：查询表是否存在（只读打开旧图谱时新表可能不存在） */
function tableExists(db: DatabaseSync, name: string): boolean {  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name) as unknown as { ok: number } | undefined;
  return row !== undefined;
}

/** 未解析调用点过滤条件（C-01 可查询） */
export interface UnresolvedFilter {
  reason?: UnresolvedReason;
  file?: string;
  callerUsr?: string;
}

/** 查询未解析调用点（纯内存过滤，供 CLI/测试/验收使用） */
export function queryUnresolvedCalls(
  graph: CodeGraph,
  filter: UnresolvedFilter = {},
): UnresolvedCall[] {
  return (graph.unresolvedCalls ?? []).filter((c) => {
    if (filter.reason !== undefined && c.reason !== filter.reason) return false;
    if (filter.file !== undefined && c.siteFile !== filter.file) return false;
    if (filter.callerUsr !== undefined && c.callerUsr !== filter.callerUsr) return false;
    return true;
  });
}

/** 未解析调用点按原因计数 */
export function unresolvedStats(
  graph: CodeGraph,
): { total: number; byReason: Record<string, number> } {
  const byReason: Record<string, number> = {};
  for (const c of graph.unresolvedCalls ?? []) {
    byReason[c.reason] = (byReason[c.reason] ?? 0) + 1;
  }
  return { total: (graph.unresolvedCalls ?? []).length, byReason };
}

/** 参数绑定过滤条件（C-02 可查询） */
export interface ParamBindingFilter {
  callerUsr?: string;
  calleeUsr?: string;
  formalUsr?: string;
  callFile?: string;
}

/** 查询实参↔形参绑定 */
export function queryParamBindings(
  graph: CodeGraph,
  filter: ParamBindingFilter = {},
): ParamBinding[] {
  return (graph.paramBindings ?? []).filter((b) => {
    if (filter.callerUsr !== undefined && b.callerUsr !== filter.callerUsr) return false;
    if (filter.calleeUsr !== undefined && b.calleeUsr !== filter.calleeUsr) return false;
    if (filter.formalUsr !== undefined && b.formalUsr !== filter.formalUsr) return false;
    if (filter.callFile !== undefined && b.callSite.file !== filter.callFile) return false;
    return true;
  });
}

/** 指针指向集过滤条件（C-04 可查询） */
export interface PointsToFilter {
  /** 变量/字段 USR（变量级记录） */
  varUsr?: string;
  /** 调用方 USR（边级记录） */
  callerUsr?: string;
  /** true=只返回未解析（空集）记录，false=只返回有候选的记录 */
  unresolved?: boolean;
}

/** 查询指针指向集（C-04） */
export function queryPointsTo(graph: CodeGraph, filter: PointsToFilter = {}): PointToRow[] {
  return (graph.pointsTo ?? []).filter((r) => {
    if (filter.varUsr !== undefined && r.varUsr !== filter.varUsr) return false;
    if (filter.callerUsr !== undefined && r.callerUsr !== filter.callerUsr) return false;
    if (filter.unresolved !== undefined && r.unresolved !== filter.unresolved) return false;
    return true;
  });
}

/** 指针指向集统计（C-04 覆盖率用）：总数、有候选数、未解析数、按 context 计数 */
export function pointsToStats(graph: CodeGraph): {
  total: number;
  resolved: number;
  unresolved: number;
  byContext: Record<string, number>;
} {
  const rows = graph.pointsTo ?? [];
  const byContext: Record<string, number> = {};
  let resolved = 0;
  for (const r of rows) {
    if (!r.unresolved) resolved++;
    byContext[r.context] = (byContext[r.context] ?? 0) + 1;
  }
  return { total: rows.length, resolved, unresolved: rows.length - resolved, byContext };
}

/** 查询 typedef 展开链（C-05）：只对 Typedef 类符号有值 */
export function queryTypedef(
  graph: CodeGraph,
  usr: string,
): { underlyingType?: string; chain?: string[] } | undefined {
  const s = graph.symbols[usr];
  if (!s || !s.typedefChain) return undefined;
  return { underlyingType: s.underlyingType, chain: s.typedefChain };
}

/** 查询函数签名规范化（C-05） */
export function querySignature(graph: CodeGraph, usr: string): Symbol['signatureInfo'] | undefined {
  return graph.symbols[usr]?.signatureInfo;
}

// ---- 行类型与映射 ----

interface DataFlowRow {
  func_usr: string;
  var_usr: string | null;
  var_name: string | null;
  kind: DataFlow['kind'];
  file: string;
  line: number;
  col: number;
  stmt_kind: string | null;
  base_var: string | null;
  field_text: string | null;
}

function rowToDataFlow(r: DataFlowRow): DataFlow {
  return {
    funcUsr: r.func_usr,
    varUsr: r.var_usr ?? undefined,
    varName: r.var_name ?? undefined,
    kind: r.kind,
    file: r.file,
    line: r.line,
    col: r.col,
    stmtKind: r.stmt_kind ?? undefined,
    baseVar: r.base_var ?? undefined,
    fieldText: r.field_text ?? undefined,
  };
}

interface EntryPointRow {
  func_usr: string;
  name: string;
  kind: EntryPoint['kind'];
  source: string;
  confidence: string;
  file: string | null;
  line: number | null;
}

function rowToEntryPoint(r: EntryPointRow): EntryPoint {
  return {
    funcUsr: r.func_usr,
    name: r.name,
    kind: r.kind,
    source: r.source,
    confidence: r.confidence as EntryPoint['confidence'],
    file: r.file ?? undefined,
    line: r.line ?? undefined,
  };
}

interface SymbolRow {
  usr: string;
  name: string;
  qualified_name: string;
  kind: Symbol['kind'];
  file: string;
  line: number;
  col: number;
  end_line: number;
  end_col: number;
  linkage: Symbol['linkage'];
  mangled_name: string | null;
  is_definition: number;
  is_implicit: number | null;
  is_external: number | null;
  is_template_instantiation: number | null;
  from_macro: number | null;
  type_text: string | null;
  is_const: number | null;
  is_constexpr: number | null;
  storage_class: string | null;
  signature: string | null;
  is_virtual: number | null;
  is_pure_virtual: number | null;
  is_static_method: number | null;
  parent_usr: string | null;
  template_args: string | null;
  points_to_set: string | null;
  underlying_type: string | null;
  typedef_chain: string | null;
  signature_info: string | null;
}

function rowToSymbol(r: SymbolRow): Symbol {
  return {
    usr: r.usr,
    name: r.name,
    qualifiedName: r.qualified_name,
    kind: r.kind,
    file: r.file,
    line: r.line,
    col: r.col,
    endLine: r.end_line,
    endCol: r.end_col,
    linkage: r.linkage,
    mangledName: r.mangled_name ?? undefined,
    isDefinition: r.is_definition === 1,
    isImplicit: bi(r.is_implicit),
    isExternal: bi(r.is_external),
    isTemplateInstantiation: bi(r.is_template_instantiation),
    fromMacro: bi(r.from_macro),
    typeText: r.type_text ?? undefined,
    isConst: bi(r.is_const),
    isConstexpr: bi(r.is_constexpr),
    storageClass: r.storage_class ?? undefined,
    signature: r.signature ?? undefined,
    isVirtual: bi(r.is_virtual),
    isPureVirtual: bi(r.is_pure_virtual),
    isStaticMethod: bi(r.is_static_method),
    parentUsr: r.parent_usr ?? undefined,
    templateArgs: unjson<string[]>(r.template_args),
    pointsToSet: unjson<string[]>(r.points_to_set),
    underlyingType: r.underlying_type ?? undefined,
    typedefChain: unjson<string[]>(r.typedef_chain),
    signatureInfo: unjson<Symbol['signatureInfo']>(r.signature_info),
  };
}

interface CallEdgeRow {
  caller_usr: string;
  callee_usr: string;
  kind: CallEdge['kind'];
  file: string;
  line: number;
  col: number;
  indirect_var: string | null;
  indirect_value: string | null;
  points_to_set: string | null;
  confidence: string | null;
}

function rowToCallEdge(r: CallEdgeRow): CallEdge {
  const indirectVar = r.indirect_var ?? undefined;
  return {
    callerUsr: r.caller_usr,
    calleeUsr: r.callee_usr,
    kind: r.kind,
    callSite: { file: r.file, line: r.line, col: r.col },
    confidence: (r.confidence as CallEdge['confidence']) ?? 'none',
    pointsToSet: unjson<string[]>(r.points_to_set),
    indirectVia: indirectVar
      ? {
          var: indirectVar,
          value: r.indirect_value ?? undefined,
          pointsToSet: unjson<string[]>(r.points_to_set),
        }
      : undefined,
  };
}

interface PointsToRow {
  id: number;
  edge_id: number | null;
  caller_usr: string | null;
  var_usr: string | null;
  field_path: string | null;
  pts_json: string;
  context: string | null;
  tu_file: string | null;
  unresolved: number | null;
}

function rowToPointTo(r: PointsToRow): PointToRow {
  return {
    callerUsr: r.caller_usr ?? undefined,
    varUsr: r.var_usr ?? undefined,
    fieldPath: r.field_path ?? undefined,
    pointsToSet: unjson<string[]>(r.pts_json) ?? [],
    context: r.context ?? '',
    tuFile: r.tu_file ?? undefined,
    unresolved: r.unresolved === 1,
  };
}

interface UnresolvedCallRow {
  site_file: string;
  site_line: number;
  site_col: number;
  caller_usr: string | null;
  callee_raw: string | null;
  reason: UnresolvedCall['reason'];
  tu_file: string | null;
  confidence: string | null;
}

function rowToUnresolvedCall(r: UnresolvedCallRow): UnresolvedCall {
  return {
    siteFile: r.site_file,
    siteLine: r.site_line,
    siteCol: r.site_col,
    callerUsr: r.caller_usr ?? undefined,
    calleeRaw: r.callee_raw ?? undefined,
    reason: r.reason,
    tuFile: r.tu_file ?? undefined,
    confidence: (r.confidence as UnresolvedCall['confidence']) ?? 'none',
  };
}

interface ParamBindingRow {
  caller_usr: string;
  callee_usr: string;
  call_file: string;
  call_line: number;
  call_col: number;
  arg_index: number;
  arg_expr: string | null;
  formal_usr: string | null;
  formal_index: number | null;
  mapping: ParamBinding['mapping'];
}

function rowToParamBinding(r: ParamBindingRow): ParamBinding {
  return {
    callerUsr: r.caller_usr,
    calleeUsr: r.callee_usr,
    callSite: { file: r.call_file, line: r.call_line, col: r.call_col },
    argIndex: r.arg_index,
    argExpr: r.arg_expr ?? undefined,
    formalUsr: r.formal_usr ?? undefined,
    formalIndex: r.formal_index ?? undefined,
    mapping: r.mapping,
  };
}

interface InheritEdgeRow {
  derived_usr: string;
  base_usr: string;
  access: string;
  is_virtual: number | null;
}

function rowToInheritEdge(r: InheritEdgeRow): InheritEdge {
  return {
    derivedUsr: r.derived_usr,
    baseUsr: r.base_usr,
    access: r.access,
    isVirtual: bi(r.is_virtual),
  };
}

interface TranslationUnitRow {
  file: string;
  flags: string;
  status: TranslationUnit['status'];
  note: string | null;
}

function rowToTranslationUnit(r: TranslationUnitRow): TranslationUnit {
  return {
    file: r.file,
    flags: JSON.parse(r.flags) as string[],
    status: r.status,
    note: r.note ?? undefined,
  };
}

interface MetaRow {
  key: string;
  value: string;
}

/** 项目级图谱路径约定 */
export function projectPaths(projectRoot: string, indexName = 'default'): StorePaths {
  const base = join(projectRoot, '.luoshu');
  return {
    graphFile: join(base, `${indexName}.graph.db`),
  };
}
