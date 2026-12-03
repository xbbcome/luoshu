/**
 * R-04 可信度报告：展示图谱的翻译单元状态、未解析调用点、各表非空率与
 * 间接调用解析率，供人工判断“这份图谱能不能信”。
 *
 * `--strict` 在质量问题（解析失败、失败 TU 缺 note、核心表为空、可选的
 * 最低解析率未达标）时退出码 1；默认只报告不阻断。
 *
 * 注意：坏 TU 是否被标记为 parse-error 取决于索引器（R-04a）。本命令只负责
 * 如实展示图谱里已有的状态，不自行猜测。
 */
import { SCHEMA_VERSION } from '@luoshu/store';
import { loadGraph } from './load.js';
import { parseFlags, parseProjectArg } from '../main.js';
import { errorPayload, writeJson } from './json-format.js';

interface StatusData {
  schema_version: number;
  expected_schema_version: number;
  stale_schema: boolean;
  generated_at: string;
  clang_version: string | null;
  svf_version: string | null;
  symbols: { total: number; project: number; external: number };
  call_edges: { total: number; by_kind: Record<string, number> };
  unresolved: { total: number; by_reason: Record<string, number> };
  param_bindings: number;
  points_to: { total: number; unresolved: number } | null;
  translation_units: {
    total: number;
    by_status: Record<string, number>;
    parse_failures: number;
    missing_note: number;
  };
  resolve_rate: { resolved: number; unresolved: number; rate: number | null };
  tables: Record<string, number>;
  quality: { ok: boolean; problems: string[] };
}

export async function runStatus(args: string[]): Promise<number> {
  const { projectRoot, rest } = parseProjectArg(args);
  const flags = parseFlags(rest);
  const json = flags.has('json');
  const strict = flags.has('strict');

  if (flags.has('ndjson')) {
    return fail(json, projectRoot, 'usage_error', 'status 暂不支持 --ndjson', 2);
  }
  const minRateRaw = flags.get('min-resolve-rate')?.[0];
  let minRate: number | null = null;
  if (minRateRaw !== undefined) {
    const n = Number(minRateRaw);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      return fail(json, projectRoot, 'usage_error', '--min-resolve-rate 需要 0~1 之间的小数', 2);
    }
    minRate = n;
  }

  let data: StatusData;
  try {
    data = buildStatus(projectRoot, minRate);
  } catch (e) {
    return fail(json, projectRoot, 'runtime_error', (e as Error).message, 1);
  }

  if (json) {
    writeJson({
      schema_version: '1',
      command: 'status',
      ok: true,
      project: projectRoot,
      data,
    });
  } else {
    printHuman(projectRoot, data);
  }
  return strict && data.quality.problems.length > 0 ? 1 : 0;
}

function buildStatus(projectRoot: string, minRate: number | null): StatusData {
  const graph = loadGraph(projectRoot);
  const raw = graph.raw;
  const meta = raw.meta;

  let project = 0;
  let external = 0;
  for (const s of graph.symbols.values()) {
    if (s.isExternal) external++;
    else project++;
  }

  const byKind: Record<string, number> = {};
  for (const e of raw.callEdges) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;

  const byReason: Record<string, number> = {};
  for (const u of raw.unresolvedCalls) byReason[u.reason] = (byReason[u.reason] ?? 0) + 1;

  const byStatus: Record<string, number> = {};
  let parseFailures = 0;
  let missingNote = 0;
  for (const tu of raw.translationUnits) {
    byStatus[tu.status] = (byStatus[tu.status] ?? 0) + 1;
    if (tu.status !== 'ok') {
      if (tu.status === 'parse-error') parseFailures++;
      if (!tu.note) missingNote++;
    }
  }

  const schemaVersion = meta.schemaVersion ?? 1;
  const pointsTo =
    schemaVersion >= 3 && raw.pointsTo
      ? {
          total: raw.pointsTo.length,
          unresolved: raw.pointsTo.filter((p) => p.unresolved).length,
        }
      : null;

  const resolved = byKind['indirect-svf'] ?? 0;
  const unresolvedIndirect = raw.unresolvedCalls.length;
  const denominator = resolved + unresolvedIndirect;
  const rate = denominator > 0 ? resolved / denominator : null;

  const tables: Record<string, number> = {
    symbols: graph.symbols.size,
    call_edges: raw.callEdges.length,
    inherit_edges: raw.inheritEdges.length,
    translation_units: raw.translationUnits.length,
    unresolved_calls: raw.unresolvedCalls.length,
    param_bindings: raw.paramBindings.length,
  };
  if (pointsTo) tables.points_to = pointsTo.total;

  const problems: string[] = [];
  if (parseFailures > 0) problems.push(`${parseFailures} 个翻译单元解析失败（status=parse-error）`);
  if (missingNote > 0) problems.push(`${missingNote} 个非 ok 翻译单元缺少失败说明（note 为空）`);
  if (graph.symbols.size === 0) problems.push('符号表为空');
  if (raw.callEdges.length === 0) problems.push('调用边为空');
  if (minRate !== null) {
    if (rate === null) problems.push('没有间接调用解析数据，无法满足 --min-resolve-rate');
    else if (rate < minRate) {
      problems.push(`间接调用解析率 ${pct(rate)} 低于要求 ${pct(minRate)}`);
    }
  }

  return {
    schema_version: meta.schemaVersion ?? 1,
    expected_schema_version: SCHEMA_VERSION,
    stale_schema: (meta.schemaVersion ?? 1) < SCHEMA_VERSION,
    generated_at: meta.generatedAt,
    clang_version: meta.clangVersion ?? null,
    svf_version: meta.svfVersion ?? null,
    symbols: { total: graph.symbols.size, project, external },
    call_edges: { total: raw.callEdges.length, by_kind: byKind },
    unresolved: { total: raw.unresolvedCalls.length, by_reason: byReason },
    param_bindings: raw.paramBindings.length,
    points_to: pointsTo,
    translation_units: {
      total: raw.translationUnits.length,
      by_status: byStatus,
      parse_failures: parseFailures,
      missing_note: missingNote,
    },
    resolve_rate: { resolved, unresolved: unresolvedIndirect, rate },
    tables,
    quality: { ok: problems.length === 0, problems },
  };
}

function printHuman(projectRoot: string, d: StatusData): void {
  const lines: string[] = [];
  lines.push(`图谱状态: ${projectRoot}`);
  lines.push(`  schema_version: ${d.schema_version}（当前 ${d.expected_schema_version}）`);
  if (d.stale_schema) lines.push('  提示: 旧版图谱，建议重新运行 luoshu index 以获得 C-01~C-05 新数据');
  lines.push(`  生成时间: ${d.generated_at}`);
  lines.push(`  clang: ${d.clang_version ?? '未知'}`);
  lines.push(`  svf: ${d.svf_version ?? '未启用'}`);
  lines.push(`  符号: ${d.symbols.total}（项目内 ${d.symbols.project} + 外部 ${d.symbols.external}）`);
  lines.push(`  调用边: ${d.call_edges.total}（${fmt(d.call_edges.by_kind)}）`);
  lines.push(`  未解析调用点: ${d.unresolved.total}（${fmt(d.unresolved.by_reason)}）`);
  lines.push(`  参数绑定: ${d.param_bindings}`);
  lines.push(
    `  指针指向集: ${d.points_to ? `${d.points_to.total}（未解析 ${d.points_to.unresolved}）` : '未采集'}`,
  );
  lines.push(
    `  翻译单元: ${d.translation_units.total}（${fmt(d.translation_units.by_status)}）` +
      `，parse-error ${d.translation_units.parse_failures}，缺 note ${d.translation_units.missing_note}`,
  );
  lines.push(
    `  间接调用解析率: ${d.resolve_rate.rate === null ? '不适用' : pct(d.resolve_rate.rate)}` +
      `（${d.resolve_rate.resolved}/${d.resolve_rate.resolved + d.resolve_rate.unresolved}）`,
  );
  if (d.quality.ok) {
    lines.push('  质量: OK');
  } else {
    lines.push(`  质量: 有问题（${d.quality.problems.length}）`);
    for (const p of d.quality.problems) lines.push(`    - ${p}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function fmt(m: Record<string, number>): string {
  const entries = Object.entries(m);
  return entries.length === 0 ? '无' : entries.map(([k, v]) => `${k}=${v}`).join(', ');
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function fail(
  _json: boolean,
  projectRoot: string,
  code: 'usage_error' | 'runtime_error',
  message: string,
  exitCode: number,
): number {
  if (_json) writeJson(errorPayload('status', code, message));
  else process.stderr.write(`错误: ${message}\n`);
  void projectRoot;
  return exitCode;
}
