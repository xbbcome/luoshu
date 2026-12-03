---
title: 洛书图谱数据字典（NDJSON 导出 v1）
status: draft
owner: 青岚（执行）
reviewers: [白砚]
updated: 2026-12-03
scope: export 行格式、逻辑表与物理列、schema_version 策略、C-01~C-09 对应与消费示例
related: [requirements/2027-Q1.md, engineering/regression-plan.md]
supersedes: null
superseded_by: null
---

# 洛书图谱数据字典（NDJSON 导出 v1）

本文档描述 `luoshu export --format ndjson` 的输出格式、每张表的列语义，
以及各数据能力（C-01 ~ C-09）与表/列的对应关系。消费方以本文档为准，
不要直接依赖 SQLite 物理布局。

## 1. 导出命令

```bash
# 全量导出到文件（stdout 留空，统计与行数校验写 stderr）
luoshu export <project> --format ndjson --out graph.ndjson

# 只要符号/调用边
luoshu export <project> --nodes
luoshu export <project> --edges

# 指定逻辑表（逗号分隔）
luoshu export <project> --tables symbols,refs,unresolved,bindings,points_to
```

- 逻辑表：`symbols`、`refs`（调用边）、`inherits`（继承边）、`tus`（编译单元）、
  `unresolved`（未解析调用点）、`bindings`（实参↔形参绑定）、`points_to`
  （指针指向集）、`def_use`（数据流）、`entries`（入口点）。
- 默认导出当前图谱实际存在的全部表；不存在的表会在 stderr 标记
  `[export] 跳过 <逻辑名>（<物理表>）`，退出码仍为 0。
- 显式 `--tables` 里写了未知逻辑名 → 退出码 2。
- 导出结束在 stderr 打印每表 `行（库内 N）` 与 `完成: 总行数 / 表数`；
  任一行数与库内 `COUNT(*)` 不一致 → 退出码 1。
- stdout 只输出 NDJSON 数据；诊断/统计一律走 stderr。

## 2. 行格式

每行一个 JSON 对象，固定三个字段：

```json
{"schema_version":4,"table":"symbols","row":{"usr":"c:@F@main#","name":"main", "...":"..."}}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema_version` | number | 与图谱 `meta.schemaVersion` 一致；旧图谱缺失时按 1 |
| `table` | string | 逻辑表名（见 §1），不是物理表名 |
| `row` | object | 该表的原始列（列名即物理列名），见 §3 |

约定：

- 空值统一为 `null`，空数组/空集合导出为 `"[]"` 字符串（列本身是 TEXT）。
- BOOLEAN 在 SQLite 里是 0/1 整数，导出保持 0/1。
- 行顺序不保证稳定，消费方不要依赖；需要稳定顺序时按主键自行排序。
- 大图谱（rxrpc 等）建议 `--out` + gzip 管道：
  `luoshu export ... --out -` 暂不支持，请用 shell 重定向。

## 3. 表与列

### 3.1 `symbols`（逻辑名 symbols）

符号主表。主键 `usr`（clang USR；无 USR 时用 `file:line:col:name`）。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `usr` | TEXT PK | 唯一符号 ID |
| `name` | TEXT | 短名 |
| `qualified_name` | TEXT | 全限定名 |
| `kind` | TEXT | Function/Method/Constructor/Destructor/Class/Struct/Union/Enum/EnumConstant/Typedef/Variable/Field/Namespace/Macro/... |
| `file` / `line` / `col` | TEXT/INT | 声明/定义位置 |
| `end_line` / `end_col` | INT | 结束位置 |
| `linkage` | TEXT | external/internal/none |
| `mangled_name` | TEXT? | C++ 修饰名 |
| `is_definition` | 0/1 | 是否定义 |
| `is_implicit` / `is_external` / `is_template_instantiation` / `from_macro` | 0/1 | 符号属性 |
| `type_text` | TEXT? | 类型文本 |
| `is_const` / `is_constexpr` | 0/1 | 常量性 |
| `storage_class` | TEXT? | static/extern/... |
| `signature` | TEXT? | 函数签名文本 |
| `is_virtual` / `is_pure_virtual` / `is_static_method` | 0/1 | C++ 方法属性 |
| `parent_usr` | TEXT? | 父作用域（方法→类） |
| `template_args` | TEXT? | 模板实参 JSON |
| `points_to_set` | TEXT? | 符号级指向集 JSON（C-04） |
| `underlying_type` | TEXT? | typedef/using 的底层类型（C-05） |
| `typedef_chain` | TEXT? | typedef 链 JSON（C-05） |
| `signature_info` | TEXT? | 结构化签名 JSON（C-05） |

### 3.2 `refs`（物理表 `call_edges`）

调用边。**没有稳定主键**，`id` 是自增整数，重索引后会变；跨图谱比较请用
`(caller_usr, callee_usr, file, line, col, kind)` 自然键。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | 仅库内标识，不稳定 |
| `caller_usr` | TEXT | 调用方符号 USR |
| `callee_usr` | TEXT | 被调方符号 USR |
| `kind` | TEXT | direct / virtual-cha / indirect-svf / external-entry（C-06 入口占位边） |
| `file` / `line` / `col` | TEXT/INT | 调用点位置 |
| `indirect_var` | TEXT? | 间接调用的表达式文本（C-01 证据） |
| `indirect_value` | TEXT? | 解析出的具体函数名/值 |
| `points_to_set` | TEXT? | 该调用点可能目标 JSON（C-04） |
| `confidence` | TEXT | high / medium / low / none（来源决定） |

### 3.3 `inherits`（物理表 `inherit_edges`）

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | 库内标识 |
| `derived_usr` / `base_usr` | TEXT | 派生类/基类 USR |
| `access` | TEXT | public/protected/private |
| `is_virtual` | 0/1? | 虚继承 |

### 3.4 `tus`（物理表 `translation_units`）

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `file` | TEXT PK | 源文件绝对路径 |
| `flags` | TEXT | 编译参数 JSON 数组 |
| `status` | TEXT | ok / parse-error / missing-compile-db / skipped |
| `note` | TEXT? | 失败原因/降级说明；`status != ok` 时必须有 |

### 3.5 `unresolved`（物理表 `unresolved_calls`，C-01）

源码里是调用、但没有落成 `refs` 边的调用点，不允许静默丢弃。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | 库内标识 |
| `site_file` / `site_line` / `site_col` | TEXT/INT | 调用点位置 |
| `caller_usr` | TEXT? | 调用方 USR（拿不到时为空） |
| `callee_raw` | TEXT? | 抽取器给出的原始目标名/表达式 |
| `reason` | TEXT | ptr-field / array-of-fnptr / cross-tu-unavailable / svf-unmatched / ambiguous-name / vararg-fnptr |
| `tu_file` | TEXT? | 所属翻译单元 |
| `confidence` | TEXT | high/medium/low/none |

### 3.6 `bindings`（物理表 `param_bindings`，C-02）

直接调用点的实参↔形参映射。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | 库内标识 |
| `caller_usr` / `callee_usr` | TEXT | 调用方/被调方 USR |
| `call_file` / `call_line` / `call_col` | TEXT/INT | 调用点 |
| `arg_index` | INT | 实参下标（从 0 开始，与源码顺序一致） |
| `arg_expr` | TEXT? | 实参源码文本（截断） |
| `formal_usr` / `formal_index` | TEXT?/INT? | 目标形参 USR/下标（可变参数可空） |
| `mapping` | TEXT | positional / vararg / default / indirect |

### 3.7 `points_to`（物理表 `points_to`，C-04）

指针指向集。`pts_json` 为 USR 字符串数组；没有已知目标时写 `[]` 且
`unresolved=1`（与“没有这条记录”区分）。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | 库内标识 |
| `edge_id` | INT? | 关联 `call_edges.id`（不稳定，仅库内） |
| `caller_usr` | TEXT? | 边级记录的调用方 |
| `var_usr` | TEXT? | 变量级记录的变量 USR |
| `field_path` | TEXT? | 字段路径（base.field 文本） |
| `pts_json` | TEXT | 候选目标 USR JSON 数组 |
| `context` | TEXT? | init / direct / virtual-cha / indirect-svf |
| `tu_file` | TEXT? | 所属翻译单元 |
| `unresolved` | 0/1 | 是否没有已知目标 |

### 3.8 `def_use`（物理表 `data_flows`，C-03，schema v4）

函数内 def-use 记录（卡14 落地）。没有 `id` 列；同一函数内多行按
`(func_usr, file, line, kind, var_usr)` 可去重。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `func_usr` | TEXT | 所属函数 USR |
| `var_usr` | TEXT? | 变量/字段 USR |
| `var_name` | TEXT? | 变量短名（供按名过滤） |
| `kind` | TEXT | def/use/write-field/read-field/deref/array-index/call-arg/return |
| `file` / `line` / `col` | TEXT/INT | 位置 |
| `stmt_kind` | TEXT? | 语句类型（decl-init/assign/param/return/call/...） |
| `base_var` / `field_text` | TEXT? | 字段/下标访问的基变量与完整表达式文本 |

### 3.9 `entries`（物理表 `entry_points`，C-06，schema v4）

入口点（卡14 落地）。`func_usr` 是主键，同一函数只保留优先级最高的一条规则。

| 列 | 类型 | 含义 |
| --- | --- | --- |
| `func_usr` | TEXT PK | 入口函数 USR |
| `name` | TEXT | 入口函数名 |
| `kind` | TEXT | process/syscall/ioctl/netlink/lib-api/exported-symbol/test/user-defined |
| `source` | TEXT | config/main/op-table/exported/name-pattern/probe |
| `confidence` | TEXT | high/medium/low |
| `file` / `line` | TEXT/INT | 入口位置 |

## 4. 版本策略

- `schema_version` 与 `meta.schemaVersion` 一致，从 1 开始递增。当前版本为 **4**：
  - v1：初始表 symbols / call_edges / inherit_edges / translation_units / meta；
  - v2：新增 unresolved_calls、param_bindings（C-01 / C-02）；
  - v3：新增 points_to，以及 typedef 链、宏常量、模板参数等列（C-04 / C-05）；
  - v4：新增 data_flows、entry_points（C-03 / C-06）。
- Q1 内只做**增量**：新表/新列 + 默认值，不删除、不改既有列语义。
- 破坏性变更（改列名/改语义/删表）必须升大版本，并在 CHANGELOG 给出迁移说明；
  SQLite schema 与 NDJSON 行格式同步升级。
- 旧图谱（schemaVersion 缺失或偏低）按只读降级：新表为空、`migrationHint` 说明，
  消费方应检查 `schema_version` 与各表是否为空。

## 5. 消费示例

`scripts/export/consume-ndjson.mjs` 读取导出的 NDJSON，逐表计数并复算
`stats` 的关键数字：

```bash
luoshu export examples/demo --out /tmp/demo.ndjson
node scripts/export/consume-ndjson.mjs /tmp/demo.ndjson
# 输出 JSON：symbols/call_edges/unresolved/bindings/points_to/tus 计数与分类，
# 以及 data_flows（def_use，按 kind 分）与 entry_points（entries，按 kind/confidence 分）
```

与 `luoshu stats examples/demo` 对照：`symbols.total`、`symbols.external`、
`call_edges.total`、`call_edges.by_kind` 应逐项一致。

## 6. 与 C 系列需求的对应

| 需求 | 数据 | 表/列 |
| --- | --- | --- |
| C-01 未解析调用点 | 未解析清单 + 置信度 | `unresolved`、`refs.confidence`、`refs.indirect_var` |
| C-02 实参绑定 | 实参↔形参 | `bindings` |
| C-03 数据流 | def/use/字段 | `def_use`（表已建，卡14 填充数据） |
| C-04 指针指向集 | 候选目标 | `points_to`、`refs.points_to_set` |
| C-05 类型/宏 | typedef 链、签名、宏 | `symbols.underlying_type`、`symbols.typedef_chain`、`symbols.signature_info`、`symbols.from_macro` |
| C-06 入口点 | 入口清单 | `entries`（表已建，卡14 填充数据） |
| C-09 批量导出 | 本文档 | 全部表 |
| R-04 可信度 | TU 状态/覆盖率 | `tus.status`、`tus.note` |
