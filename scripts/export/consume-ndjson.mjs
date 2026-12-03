#!/usr/bin/env node
/**
 * C-09 消费示例：读取 `luoshu export --format ndjson` 的输出，逐表计数，
 * 复算 `luoshu stats` 的关键数字（符号总数/项目内/外部、调用边总数/分类、
 * 未解析点、绑定、指向集、TU 状态）。全部逻辑只用 Node 标准库，可直接搬进
 * 下游 pipeline。
 *
 * 用法: node scripts/export/consume-ndjson.mjs <graph.ndjson>
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const file = process.argv[2];
if (!file) {
  console.error('用法: node scripts/export/consume-ndjson.mjs <graph.ndjson>');
  process.exit(2);
}

const result = {
  schema_version: null,
  rows: 0,
  tables: {},
  symbols: { total: 0, project: 0, external: 0 },
  call_edges: { total: 0, by_kind: {} },
  unresolved: { total: 0, by_reason: {}, with_confidence: 0 },
  bindings: { total: 0, by_mapping: {} },
  points_to: { total: 0, unresolved: 0 },
  data_flows: { total: 0, by_kind: {} },
  entry_points: { total: 0, by_kind: {}, by_confidence: {} },
  translation_units: { total: 0, by_status: {} },
  invalid_lines: 0,
};

const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    result.invalid_lines++;
    continue;
  }
  if (result.schema_version === null) result.schema_version = rec.schema_version;
  else if (rec.schema_version !== result.schema_version) result.invalid_lines++;
  result.rows++;
  result.tables[rec.table] = (result.tables[rec.table] ?? 0) + 1;

  const row = rec.row ?? {};
  switch (rec.table) {
    case 'symbols':
      result.symbols.total++;
      if (row.is_external) result.symbols.external++;
      else result.symbols.project++;
      break;
    case 'refs':
      result.call_edges.total++;
      result.call_edges.by_kind[row.kind] = (result.call_edges.by_kind[row.kind] ?? 0) + 1;
      break;
    case 'unresolved':
      result.unresolved.total++;
      result.unresolved.by_reason[row.reason] = (result.unresolved.by_reason[row.reason] ?? 0) + 1;
      if (row.confidence && row.confidence !== 'none') result.unresolved.with_confidence++;
      break;
    case 'bindings':
      result.bindings.total++;
      result.bindings.by_mapping[row.mapping] = (result.bindings.by_mapping[row.mapping] ?? 0) + 1;
      break;
    case 'points_to':
      result.points_to.total++;
      if (row.unresolved) result.points_to.unresolved++;
      break;
    case 'def_use':
      result.data_flows.total++;
      result.data_flows.by_kind[row.kind] = (result.data_flows.by_kind[row.kind] ?? 0) + 1;
      break;
    case 'entries':
      result.entry_points.total++;
      result.entry_points.by_kind[row.kind] = (result.entry_points.by_kind[row.kind] ?? 0) + 1;
      result.entry_points.by_confidence[row.confidence] =
        (result.entry_points.by_confidence[row.confidence] ?? 0) + 1;
      break;
    case 'tus':
      result.translation_units.total++;
      result.translation_units.by_status[row.status] =
        (result.translation_units.by_status[row.status] ?? 0) + 1;
      break;
    default:
      break;
  }
}

console.log(JSON.stringify(result, null, 2));
if (result.invalid_lines > 0) {
  console.error(`[consume] ${result.invalid_lines} 行非法或 schema_version 不一致`);
  process.exitCode = 1;
}
