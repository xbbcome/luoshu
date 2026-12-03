/**
 * C-09 批量数据导出：把图谱 SQLite 中的表逐行导出为 NDJSON。
 *
 * 设计：表清单用「逻辑名 -> 物理表名」注册表，物理表通过 sqlite_master 探测；
 * v3 新表（points_to / data_flows / entry_points）未落地时自动跳过并在 stderr 说明，
 * 落地后无需改代码即可纳入。每行固定为：
 *   {"schema_version": 3, "table": "symbols", "row": {...}}
 * stdout 只输出数据；统计与行数校验写 stderr；行数与库内 COUNT(*) 不一致时退出码 1。
 */
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectPaths } from '@luoshu/store';
import { parseFlags, parseProjectArg } from '../main.js';

/** 逻辑表名 -> 物理表名（顺序即默认导出顺序） */
const TABLE_REGISTRY: ReadonlyArray<readonly [string, string]> = [
  ['symbols', 'symbols'],
  ['refs', 'call_edges'],
  ['inherits', 'inherit_edges'],
  ['tus', 'translation_units'],
  ['unresolved', 'unresolved_calls'],
  ['bindings', 'param_bindings'],
  ['points_to', 'points_to'],
  ['def_use', 'data_flows'],
  ['entries', 'entry_points'],
];

const LOGICAL = new Map(TABLE_REGISTRY);

interface ExportOptions {
  projectRoot: string;
  indexName: string;
  tables: ReadonlyArray<readonly [string, string]>;
  out: string | null;
}

export async function runExport(args: string[]): Promise<number> {
  try {
    const opts = parseExportArgs(args);
    return exportTables(opts);
  } catch (e) {
    process.stderr.write(`错误: ${(e as Error).message}\n`);
    return (e as Error & { usage?: boolean }).usage ? 2 : 1;
  }
}

function parseExportArgs(args: string[]): ExportOptions {
  const { projectRoot, rest } = parseProjectArg(args);
  const flags = parseFlags(rest);

  const format = flags.get('format')?.[0] ?? 'ndjson';
  if (format !== 'ndjson') throw usageError(`不支持的格式: ${format}（目前仅支持 ndjson）`);

  const indexName = flags.get('name')?.[0] ?? 'default';

  let tables: Array<readonly [string, string]>;
  const explicit = flags.get('tables')?.[0];
  if (explicit) {
    tables = explicit.split(',').map((name) => {
      const t = name.trim();
      if (!t) throw usageError('--tables 含空表名');
      const physical = LOGICAL.get(t);
      if (!physical) throw usageError(`未知逻辑表: ${t}（可选: ${[...LOGICAL.keys()].join(', ')}）`);
      return [t, physical] as const;
    });
  } else if (flags.has('nodes')) {
    tables = [['symbols', 'symbols']];
  } else if (flags.has('edges')) {
    tables = TABLE_REGISTRY.filter(([l]) => l === 'refs' || l === 'inherits');
  } else {
    tables = [...TABLE_REGISTRY];
  }

  if (new Set(tables.map(([l]) => l)).size !== tables.length) {
    throw usageError('--tables 含重复表名');
  }

  const outArg = flags.get('out')?.[0];
  return {
    projectRoot,
    indexName,
    tables,
    out: outArg && outArg !== 'true' ? resolve(outArg) : null,
  };
}

function exportTables(opts: ExportOptions): number {
  const { graphFile } = projectPaths(opts.projectRoot, opts.indexName);
  if (!existsSync(graphFile)) {
    throw runtimeError(`未找到图谱: ${graphFile}\n请先运行: luoshu index <root>`);
  }

  const db = new DatabaseSync(graphFile, { readOnly: true });
  try {
    const existing = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((r) => String(r.name)),
    );
    const schemaVersion = readSchemaVersion(db);

    const selected = opts.tables.filter(([logical, physical]) => {
      if (existing.has(physical)) return true;
      process.stderr.write(`[export] 跳过 ${logical}（${physical}）：当前图谱 schema 无此表\n`);
      return false;
    });
    if (selected.length === 0) throw runtimeError('没有可导出的表');

    let fd: number;
    let close = false;
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      fd = openSync(opts.out, 'w');
      close = true;
    } else {
      fd = 1;
    }

    let total = 0;
    let mismatch = 0;
    try {
      for (const [logical, physical] of selected) {
        const expected = Number(
          (db.prepare(`SELECT COUNT(*) AS c FROM "${physical}"`).get() as { c: number }).c,
        );
        let rows = 0;
        for (const row of db.prepare(`SELECT * FROM "${physical}"`).iterate()) {
          writeSync(fd, JSON.stringify({ schema_version: schemaVersion, table: logical, row }) + '\n');
          rows++;
        }
        total += rows;
        if (rows !== expected) mismatch++;
        process.stderr.write(
          `[export] ${logical}（${physical}）: ${rows} 行（库内 ${expected}）${
            rows === expected ? '' : ' —— 不一致'
          }\n`,
        );
      }
    } finally {
      if (close) closeSync(fd);
    }

    process.stderr.write(
      `[export] 完成: ${total} 行 / ${selected.length} 张表，schema_version=${schemaVersion}${
        opts.out ? `，输出 ${opts.out}` : ''
      }\n`,
    );
    if (mismatch > 0) {
      process.stderr.write(`[export] 行数校验失败: ${mismatch} 张表与库内计数不一致\n`);
      return 1;
    }
    return 0;
  } finally {
    db.close();
  }
}

/** meta.schema_version（兼容旧图谱无版本号 -> 1） */
function readSchemaVersion(db: DatabaseSync): number {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as
      | { value: string }
      | undefined;
    if (!row) return 1;
    const parsed = JSON.parse(String(row.value));
    const n = Number(parsed);
    return Number.isFinite(n) ? n : 1;
  } catch {
    return 1;
  }
}

function usageError(message: string): Error {
  const e = new Error(message) as Error & { usage?: boolean };
  e.usage = true;
  return e;
}

function runtimeError(message: string): Error {
  const e = new Error(message) as Error & { usage?: boolean };
  e.usage = false;
  return e;
}
