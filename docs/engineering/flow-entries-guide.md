---
title: flow / entries / reach --entries 使用指南
status: draft
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-03
scope: C-03 函数内 def-use 与 C-06 入口点、从入口出发的可达性：命令用法、输出列、JSON 字段与已知限制
related: [requirements/2027-Q1.md, engineering/entry-rules.md, engineering/data-schema.md, design/system-design.md]
supersedes: null
superseded_by: null
---

# flow / entries / reach --entries 使用指南

本文面向使用 `luoshu` 查询图谱的人，说明 C-03（函数内 def-use）与 C-06（入口点、从入口出发的可达性）落地的三个命令：`flow`、`entries`、`reach --entries`。规则本身的取值定义（优先级、kind/source/confidence）见 [入口点规则与 external 占位边](entry-rules.md)，表和列的机器可读定义见 [图谱数据字典](data-schema.md)。

## 0. 前置

- 先建图：`luoshu index <project>`，产物是 `<project>/.luoshu/default.graph.db`（schema v4，包含 `data_flows` 与 `entry_points` 两张表）。
- 本文示例全部在仓库自带的 `examples/demo` 上复跑（含 `examples/demo/regression-dataflow/` 下三个 C 夹具），输出中的绝对路径是实测原样。
- 两种跑法等价：
  - Windows / 已构建：`pnpm cli <command> ...`
  - WSL：`npx tsx packages/cli/src/main.ts <command> ...`
- `flow`、`entries`、`reach --entries` 都支持 `--json`（单行 JSON）与 `--ndjson`（每行一个对象）。

## 1. flow：列出函数内 def-use

```text
luoshu flow <project> <function|var> [--var <name>] [--json] [--ndjson]
```

- 第一个位置参数是函数时，列出该函数体内的全部 def-use 行；加 `--var <name>` 只保留该变量（按变量名或变量 USR 匹配）。
- 第一个位置参数不是函数、而是变量名时，跨函数列出同名变量的 def-use 行。

### 1.1 函数视角（实测）

命令：

```bash
pnpm cli flow examples/demo list_sum
```

输出（13 行）：

```text
list_sum 的 def-use（13 行）:
  head:
    def         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:15:40  stmt=param
    use         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:17:28  stmt=expr
  total:
    def         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:16:9  stmt=decl-init
    def         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:19:9  stmt=compound-assign
    return      /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:22:5  stmt=return
    use         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:22:12  stmt=expr
  p:
    def         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:17:24  stmt=decl-init
    use         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:18:12  stmt=expr
    use         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:19:18  stmt=expr
    read-field  /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:19:21  stmt=expr base=p field=p->value
    def         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:20:9  stmt=assign
    use         /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:20:13  stmt=expr
    read-field  /mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/linked_list.c:20:16  stmt=expr base=p field=p->next
```

### 1.2 变量视角与按变量过滤（实测）

```bash
pnpm cli flow examples/demo p
pnpm cli flow examples/demo list_sum --var p
```

两条命令的正文相同（7 行，`p` 只在 `linked_list.c` 中有 def-use 行；首行标题不同：变量视角是「变量的 def-use（7 行）」，函数视角是「list_sum 的 def-use（7 行）」）：

```text
变量的 def-use（7 行）:
  p:
    def         .../linked_list.c:17:24  stmt=decl-init
    use         .../linked_list.c:18:12  stmt=expr
    use         .../linked_list.c:19:18  stmt=expr
    read-field  .../linked_list.c:19:21  stmt=expr base=p field=p->value
    def         .../linked_list.c:20:9   stmt=assign
    use         .../linked_list.c:20:13  stmt=expr
    read-field  .../linked_list.c:20:16  stmt=expr base=p field=p->next
```

（上面为了让每条对齐，把路径前缀缩写成 `...`；实际输出是绝对路径。）

### 1.3 输出列含义

| 概念 | 取值 | 含义 |
| --- | --- | --- |
| `kind` | `def` | 定义点：形参、带初始化的局部变量声明、赋值左侧、复合赋值左侧 |
| | `use` | 读取：变量在表达式中被求值（调用实参、字段基址等已单独计入的除外） |
| | `return` | 出现在 return 表达式里的读取 |
| | `deref` | 解引用（`*p`） |
| | `read-field` | 读字段（`p->value`、`obj.field`、`items[i].weight`），`base_var`/`field_text` 给出基变量与整段表达式 |
| | `write-field` | 写字段（`p->next = ...`） |
| | `array-index` | 下标表达式（`items[i]`），函数式实参另计 |
| | `call-arg` | 函数调用的实参读取（形参绑定见 C-02 的 `param_bindings`） |
| `file:line:col` | — | 该行在源码中的位置（列从 1 开始） |
| `stmt_kind` | `param` / `decl-init` / `assign` / `compound-assign` / `return` / `expr` | 该定义/使用所在的语句形态 |
| `base_var` / `field_text` | 字符串或空 | 字段访问行才有；`base_var` 是基变量名，`field_text` 是完整表达式文本 |
| `var_usr` | USR 或空 | 变量符号的 USR；无法解析到符号（如匿名临时）时为空 |

### 1.4 JSON 字段

`--json` 输出一个对象（`schema_version` 固定为 `"1"`），下面是 `flow examples/demo list_sum --var total --json` 的实测值（为便于阅读重新缩进；文件路径前缀缩写成 `.../`，`function` 只保留了部分字段，`data` 行与 `meta` 的字段和值未改）：

```json
{
  "schema_version": "1",
  "command": "flow",
  "ok": true,
  "project": "/mnt/d/code-space/luoshu-code-ds/examples/demo",
  "function": { "usr": "c:linked_list.c@F@list_sum", "name": "list_sum", "kind": "Function", "line": 15 },
  "data": [
    { "func_usr": "c:linked_list.c@F@list_sum", "var_usr": "c:linked_list.c@308@F@list_sum@total",
      "var_name": "total", "kind": "def", "file": ".../linked_list.c", "line": 16, "col": 9,
      "stmt_kind": "decl-init", "base_var": null, "field_text": null },
    { "func_usr": "c:linked_list.c@F@list_sum", "var_usr": "c:linked_list.c@308@F@list_sum@total",
      "var_name": "total", "kind": "def", "file": ".../linked_list.c", "line": 19, "col": 9,
      "stmt_kind": "compound-assign", "base_var": null, "field_text": null },
    { "func_usr": "c:linked_list.c@F@list_sum", "var_usr": "c:linked_list.c@308@F@list_sum@total",
      "var_name": "total", "kind": "return", "file": ".../linked_list.c", "line": 22, "col": 5,
      "stmt_kind": "return", "base_var": null, "field_text": null },
    { "func_usr": "c:linked_list.c@F@list_sum", "var_usr": "c:linked_list.c@308@F@list_sum@total",
      "var_name": "total", "kind": "use", "file": ".../linked_list.c", "line": 22, "col": 12,
      "stmt_kind": "expr", "base_var": null, "field_text": null }
  ],
  "meta": { "total": 4, "var": "total" }
}
```

- `function` 在按变量查询时可能缺省；`meta.total` 是过滤后的行数，`meta.var` 回显 `--var`。
- `--ndjson` 时每行一个数据行对象，`type: "dataflow"`；没有 summary 行。

### 1.5 与 points_to 的关系

`flow` 回答「函数体内谁定义、谁使用这个变量」；指针指向集（C-04，`points_to` 表 / `call_edges.points_to_set`）回答「这个指针/这个调用点可能指向哪些函数」。两者是独立证据：

- `flow` 不解引用指针，不消费 `points_to`，也不做跨函数传播。
- 由函数指针表或虚表产生的调用边在 `callees`/`reach` 里会出现，`kind` 为 `virtual-cha`（置信度 medium）或 `indirect-svf`（置信度 low）；是否可信要结合 `points_to` 与未解析调用（`unresolved_calls`）判断。

## 2. entries：入口点清单

```text
luoshu entries <project> [--kinds <k1,k2,...>] [--json] [--ndjson]
```

命令：

```bash
pnpm cli entries examples/demo
```

输出（实测，3 个入口）：

```text
op_recv  kind=lib-api  source=op-table:g_ops  confidence=medium [/mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/fn_ptr_table.c:14]
op_send  kind=lib-api  source=op-table:g_ops  confidence=medium [/mnt/d/code-space/luoshu-code-ds/examples/demo/regression-dataflow/fn_ptr_table.c:10]
main  kind=process  source=main  confidence=high [/mnt/d/code-space/luoshu-code-ds/examples/demo/src/main.cpp:10]
(共 3 个入口)
```

- `--kinds` 按入口类别过滤，只接受 8 种：`process`、`syscall`、`ioctl`、`netlink`、`lib-api`、`exported-symbol`、`test`、`user-defined`；写错会按用法错误退出（exit 2）。对 demo 执行 `entries examples/demo --kinds process` 只输出 main 一行；`--kinds exported-symbol` 输出「(共 0 个入口)」，仍 exit 0。
- JSON：`{"command":"entries","data":[{func_usr,name,kind,source,confidence,file,line}],"meta":{"total":3,"kinds":null}}`；`--ndjson` 时每行 `type: "entry"`。

### 2.1 判定优先级（摘录，完整规则见 entry-rules.md）

同一函数被多条规则命中时只保留置信度最高的一条；置信度相同时按下列顺序先到先得：

| 顺序 | 规则 | source | 默认 kind | confidence |
| --- | --- | --- | --- | --- |
| 1 | 项目根 `luoshu.entries.json` 的 `entries` | `config:<name>` | 配置指定，缺省 `user-defined` | high |
| 2 | `main` / `wmain` / `WinMain` 的定义 | `main` | `process` | high |
| 3 | 操作表注册（抽取器的 entryHint：全局/静态变量初始化器里出现函数地址） | `op-table:<表名>.<字段>` | 按字段名推断（含 ioctl/netlink，否则 lib-api） | medium |
| 4 | 内核 `EXPORT_SYMBOL*` 生成的 `__UNIQUE_ID_addressable_<name>_<n>` 别名 | `exported-symbol` | `exported-symbol` | high |
| 5 | 名字约定（配置 `namePatterns` + 内置 `^test_`） | `name-pattern:<正则>` | 配置指定或 `test` | low |

### 2.2 误报边界

- **名字约定**：内置只匹配 `^test_`，它会把「恰好以 test_ 开头的普通函数」也标成 `test` 入口（low 置信度），这是本规则已知的误报面；需要精确时用 `luoshu.entries.json` 显式配置，或把误报函数写进 `disable`。
- **操作表启发**：只看全局/静态变量的**静态初始化器**里出现的函数地址。`examples/demo` 的 `g_ops`（`fn_ptr_table.c`）是静态初始化，因此 op_send/op_recv 被识别为 `lib-api`；而 `engine.c` 的 `g_cb` 是 `static callback_t g_cb = 0;` 后由 `register_callback()` 在运行时赋值——它不会被识别成入口。这既是避免误报的设计，也是漏报：**运行时注册**（包括 chain 式的回调注册）目前识别不到。
- **EXPORT_SYMBOL 别名**：别名必须唯一解析到项目内符号；一个别名对应多个同名符号时跳过，宁缺毋滥。
- **配置错误**：`luoshu.entries.json` 不是合法 JSON 或顶层不是对象时，索引不中断，索引器在 stderr 提示并按空配置继续。
- **`<external>` 占位边**：对没有任何入边的入口，索引器会补一条 `callerUsr: "<external>"`、`kind: "external-entry"` 的边（置信度沿用入口的置信度）。它只用于表达「进程外入口」，查询侧注意：`callees`/`callers` 会把它当作一条边返回；`reach --entries` 不会从 `<external>` 继续展开。

## 3. reach --entries：从入口出发的可达性

```text
luoshu reach <project> --entries [--kinds <k1,k2,...>] [--system] [--same-tu] [--json] [--ndjson]
```

命令：

```bash
pnpm cli reach examples/demo --entries
```

输出（实测）：

```text
从 3 个入口出发可达 17 个函数（21 条边）
```

- 语义：对 `entries` 选出的每个入口分别做 BFS（最大深度 64），把所有可达函数取并集，再补上这些函数之间实际存在的调用边（按 `caller|callee|kind|file:line:col` 去重）；入口函数自身包含在结果里。
- 源码里 `static` 的源函数同样会被列出（如 demo 的 `op_send`/`op_recv`、`static` 的 `list_sum` 若被入口调用）；`reach` 不按文件过滤，只按边。
- `--kinds` 在这里是**边类型过滤**（`direct` / `virtual-cha` / `indirect-svf`，与其它查询命令一致），**不是**入口类别；写入口类别会按用法错误退出，例如 `reach examples/demo --entries --kinds process` 报「未知的边类型: process（可选 direct / virtual-cha / indirect-svf）」（exit 2）。只看直接调用时用 `reach examples/demo --entries --kinds direct`（demo 实测：「从 3 个入口出发可达 15 个函数（17 条边）」）。要按入口类别过滤，先用 `entries --kinds ...` 看清单，再决定是否整体做 reach。
- `--same-tu` 只保留「调用点与被调方在同一文件」的边：demo 上同一入口集合变成「从 3 个入口出发可达 3 个函数（2 条边）」。
- `--system` 把系统头里的外部函数也计入结果（默认隐藏）：demo 上变成「从 3 个入口出发可达 18 个函数（23 条边）」。
- `<external>` 占位边不参与 BFS（其 caller 不是真实函数）。
- JSON：`data.functions`、`data.edges`，`meta.entries`、`meta.entry_count`、`meta.function_count`、`meta.edge_count`、`meta.max_depth=64`、`meta.system`、`meta.same_tu`。`--ndjson` 时首行 `type: "summary"`，随后 `type: "function"`、`type: "edge"`。

### 3.1 同 TU 限制

- def-use（`flow`）**只在单个函数体内**：每个编译单元独立抽取，没有跨函数的 def-use 链，也没有跨函数污点传播（这是 C-03 的明确范围外项）。
- `reach` 基于全图的调用边，能跨文件。但边本身来自各 TU 的 AST/SVF 解析：函数指针表、虚表、间接调用只有在解析出边时才能连上；解析不到的调用点记录在 `unresolved_calls`，不会凭空生成可达性。
- `--same-tu` 会把跨文件边裁掉，适合排查「这一层的可达性有多少来自跨 TU 调用」，不适合判断真实可达面。

## 4. 已知限制与后续

- **跨 TU 数据流未实现**：`flow` 不跨函数，C-03 的验收口径也只在单函数体内。rxrpc 语料的「入口 → sink」全量可达性、入口普查与跨 TU 结论由卡 20（rxrpc P1 全量验证报告）给出。
- **间接调用仍偏弱**：由函数指针表/虚表产生的边置信度为 medium/low；未解析调用点不会被当成边，`reach` 不会为它们虚构路径。
- **入口漏报**：运行时注册（如 `register_callback` 给全局函数指针赋值）不会被 op-table 规则识别；需要时在 `luoshu.entries.json` 显式登记。
- **数据规模**：单个内核 TU（如 `af_rxrpc.c`）用原生抽取器完整跑一次约 150 秒量级（开发机 WSL、`/mnt/d` 路径），整语料入口普查请参考卡 20 的报告。

## 5. 相关文档

- [入口点规则与 `<external>` 占位边](entry-rules.md)：优先级、kind/source/confidence 的完整定义与配置格式。
- [图谱数据字典](data-schema.md)：`data_flows`（逻辑表 `def_use`）、`entry_points`（逻辑表 `entries`）、`points_to`、`refs` 的列定义与 schema 版本策略。
- [2027 Q1 需求：C-03 / C-06 验收口径](../requirements/2027-Q1.md)。
