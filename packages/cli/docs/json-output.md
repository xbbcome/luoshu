# 查询命令 JSON / NDJSON 输出（schema v1）

R-02 的机器可读输出契约。实现见 `src/commands/json-format.ts` 与 `src/commands/query-cmd.ts`。

## 调用方式

```bash
luoshu stats   <project> --json
luoshu symbols <project> --json [--limit N] [--kind K] [--name S] [--system]
luoshu callees <project> <function> --json [--kinds ...] [--system] [--same-tu]
luoshu callers <project> <function> --json [--kinds ...] [--system] [--same-tu]
luoshu chain   <project> <from> <to> --json [--kinds ...] [--max-depth N] [--limit N]
luoshu reach   <project> <function> --json [--kinds ...] [--max-depth N]
```

`--ndjson` 与 `--json` 用法相同，二者互斥（同时给出按参数错误处理）。

## 共同约定

- `schema_version`：字符串 `"1"`，只增不改；破坏性变更提升版本号。
- JSON 模式 stdout 恰好一行（一个对象，末尾换行）。
- NDJSON 模式 stdout 每行一个对象；空结果输出 0 行。
- 成功时 stdout 只有数据，诊断信息写 stderr。
- 可选标量缺省为 `null`；`points_to_set` 缺省为 `[]`；`template_args` 缺省为 `null`。
- 路径为绝对路径（与图谱内记录一致）。
- 键名使用 snake_case。

## 包络（JSON）

成功：

```json
{ "schema_version": "1", "command": "stats", "ok": true, "project": "/abs/project", "data": { ... } }
```

失败（仍是一行合法 JSON，退出码见下）：

```json
{ "schema_version": "1", "command": "stats", "ok": false, "error": { "code": "runtime_error", "message": "未找到图谱: ..." } }
```

`error.code`：

| code | 退出码 | 含义 |
| --- | --- | --- |
| `usage_error` | 2 | 缺参数、未知边类型、非法数字、`--json` 与 `--ndjson` 同用 |
| `runtime_error` | 1 | 图谱不存在、图谱读取/解析失败等运行时错误 |

成功退出码为 0。

## 各命令 data

### stats

```json
{
  "symbols": { "total": 0, "project": 0, "external": 0 },
  "function_symbols": 0,
  "call_edges": { "total": 0, "by_kind": { "direct": 0, "virtual-cha": 0, "indirect-svf": 0 } },
  "inherit_edges": 0,
  "translation_units": 0,
  "project_root": "/abs/project",
  "generated_at": "2026-01-01T00:00:00.000Z",
  "clang_version": null,
  "svf_version": null,
  "kind_counts": { "Function": 0 }
}
```

### symbols

- JSON：`data` 是符号数组；`meta = { total, shown, limit, hidden_external, kind, name, system }`。
- NDJSON：每行 `{ schema_version, command:"symbols", type:"symbol", symbol: SymbolJson }`。

`SymbolJson` 字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `usr` | string | 唯一符号 ID |
| `name` / `qualified_name` | string | 名字 / 全限定名 |
| `kind` | string | 18 种符号类别之一 |
| `file` / `line` / `col` | string/number | 声明位置 |
| `end_line` / `end_col` | number | 结束位置 |
| `linkage` | string | 链接属性 |
| `is_definition` / `is_external` / `is_virtual` | boolean | 布尔标记 |
| `is_implicit` / `is_template_instantiation` / `from_macro` | boolean/null | 可选标记 |
| `is_const` / `is_constexpr` / `is_static_method` / `is_pure_virtual` | boolean/null | 可选标记 |
| `mangled_name` / `type_text` / `storage_class` / `signature` / `parent_usr` | string/null | 可选信息 |
| `template_args` | string[]/null | 模板实参 |

### callees / callers

- JSON：`data` 数组，元素 `{ callee|caller: SymbolJson, edges: EdgeJson[], by_kind: {direct,virtual-cha,indirect-svf} }`；顶层还有 `function: SymbolJson`、`meta = { total, hidden_external, system, same_tu, edge_kinds }`。
- NDJSON：每行 `{ schema_version, command, type:"callee"|"caller", callee|caller, edges, by_kind }`。

`EdgeJson` 字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `caller_usr` / `callee_usr` | string | 边两端 USR |
| `kind` | string | `direct` / `virtual-cha` / `indirect-svf` |
| `call_site` | `{file,line,col}` / null | 调用点；间接边拿不到位置时为 null |
| `indirect_via` | `{var,value,points_to_set}` / null | 间接调用证据 |

### chain

- JSON：`data` 是路径数组，元素 `{ nodes: SymbolJson[], edges: EdgeJson[], kinds: string[] }`；顶层还有 `from`、`to`、`meta = { total, limit, max_depth, system, same_tu, edge_kinds }`。
- NDJSON：每行 `{ schema_version, command:"chain", type:"path", nodes, edges, kinds }`；无路径时 0 行。
- 空结果不是错误：`data: []`、退出码 0。

### reach

- JSON：`data = { functions: SymbolJson[], edges: EdgeJson[] }`（`functions` 含起点自身）；`meta = { function_count, edge_count, max_depth, system, same_tu, edge_kinds }`。
- NDJSON：首行 `type:"summary"`（含 function/function_count/edge_count），随后每个函数一行 `type:"function"`，每条边一行 `type:"edge"`。

## 人类输出

不带 `--json`/`--ndjson` 时走原有文本输出，逻辑与改造前逐字节一致；`--json` 仅是输出模式，不改变查询语义（过滤、排序、截断与人类模式相同）。
