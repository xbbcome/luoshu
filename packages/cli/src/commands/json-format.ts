/**
 * R-02：查询命令的机器可读输出。
 *
 * 设计约定（schema_version = 1）：
 * - `--json`：stdout 输出一个 JSON 对象（包络），字段见下方接口。
 * - `--ndjson`：stdout 每行输出一个 JSON 对象；数组型结果每条一行，
 *   stats 只输出一行；空结果输出 0 行。
 * - 字段名使用 snake_case，与已有的 SQLite 列名风格一致。
 * - 未知/缺省的可选标量固定输出 null；可选数组固定输出 null 或 []（见各字段）。
 * - 成功时 stdout 只有数据；诊断信息（含错误提示）走 stderr。
 * - 成功时 JSON 包络带 `ok: true`；错误时 stdout 输出
 *   `{ schema_version, command, ok: false, error: { code, message } }`，
 *   code 为 `usage_error`（退出码 2）或 `runtime_error`（退出码 1）。
 * - NDJSON 记录不带 `ok`（能逐行拿到记录即成功；出错时 stdout 只有一个错误对象）。
 *
 * 字段只增不改；破坏性变更必须提升 SCHEMA_VERSION。
 */
import type { CallEdge, EdgeKind, Symbol } from '@luoshu/core';

export const SCHEMA_VERSION = '1';

export type OutputMode = 'json' | 'ndjson';

/** 符号的稳定 JSON 表示 */
export interface SymbolJson {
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
  is_definition: boolean;
  is_external: boolean;
  is_virtual: boolean;
  is_implicit: boolean | null;
  is_template_instantiation: boolean | null;
  from_macro: boolean | null;
  is_const: boolean | null;
  is_constexpr: boolean | null;
  is_static_method: boolean | null;
  is_pure_virtual: boolean | null;
  mangled_name: string | null;
  type_text: string | null;
  storage_class: string | null;
  signature: string | null;
  parent_usr: string | null;
  template_args: string[] | null;
}

/** 调用边的稳定 JSON 表示 */
export interface EdgeJson {
  caller_usr: string;
  callee_usr: string;
  kind: EdgeKind;
  call_site: { file: string; line: number; col: number } | null;
  indirect_via: {
    var: string;
    value: string | null;
    points_to_set: string[];
  } | null;
}

export function symbolJson(s: Symbol): SymbolJson {
  return {
    usr: s.usr,
    name: s.name,
    qualified_name: s.qualifiedName,
    kind: s.kind,
    file: s.file,
    line: s.line,
    col: s.col,
    end_line: s.endLine,
    end_col: s.endCol,
    linkage: s.linkage,
    is_definition: s.isDefinition,
    is_external: s.isExternal === true,
    is_virtual: s.isVirtual === true,
    is_implicit: s.isImplicit ?? null,
    is_template_instantiation: s.isTemplateInstantiation ?? null,
    from_macro: s.fromMacro ?? null,
    is_const: s.isConst ?? null,
    is_constexpr: s.isConstexpr ?? null,
    is_static_method: s.isStaticMethod ?? null,
    is_pure_virtual: s.isPureVirtual ?? null,
    mangled_name: s.mangledName ?? null,
    type_text: s.typeText ?? null,
    storage_class: s.storageClass ?? null,
    signature: s.signature ?? null,
    parent_usr: s.parentUsr ?? null,
    template_args: s.templateArgs ?? null,
  };
}

export function edgeJson(e: CallEdge): EdgeJson {
  return {
    caller_usr: e.callerUsr,
    callee_usr: e.calleeUsr,
    kind: e.kind,
    call_site: e.callSite
      ? { file: e.callSite.file, line: e.callSite.line, col: e.callSite.col }
      : null,
    indirect_via: e.indirectVia
      ? {
          var: e.indirectVia.var,
          value: e.indirectVia.value ?? null,
          points_to_set: e.indirectVia.pointsToSet ?? [],
        }
      : null,
  };
}

/** 输出一个 JSON 对象（带换行），供 --json 使用 */
export function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** 输出 NDJSON，每行一个对象，供 --ndjson 使用 */
export function writeNdjson(records: unknown[]): void {
  for (const r of records) process.stdout.write(`${JSON.stringify(r)}\n`);
}

/** 机器可读的错误对象（stdout 用） */
export function errorPayload(command: string, code: 'usage_error' | 'runtime_error', message: string) {
  return { schema_version: SCHEMA_VERSION, command, ok: false, error: { code, message } };
}
