---
title: 洛书使用手册
status: active
owner: 知微（UX）
reviewers: [白砚]
updated: 2026-12-03
scope: 安装、命令参考、查询用法、已知限制与排障
related: [design/system-design.md, engineering/data-schema.md, engineering/entry-rules.md, engineering/flow-entries-guide.md, delivery/validation/rxrpc.md]
supersedes: null
superseded_by: null
cli: luoshu 0.1.0（index/symbols/callees/callers/chain/reach/stats/toolchain/flow/entries/export/status）
---

# 洛书（Luoshu）使用手册

> 面向 C/C++ 场景的代码图谱工具。底座 **Clang + LLVM + SVF**，编排与构建语言 **Node.js（TypeScript）**。
> 本手册覆盖：安装、索引、查询、数据模型、编程 API、离线部署与排障。

---

## 目录

1. [核心能力](#1-核心能力)
2. [环境要求](#2-环境要求)
3. [安装](#3-安装)
4. [快速开始](#4-快速开始)
5. [命令参考](#5-命令参考)
6. [边类型与符号类型](#6-边类型与符号类型)
7. [编译数据库与启发式发现](#7-编译数据库与启发式发现)
8. [数据模型与存储](#8-数据模型与存储)
9. [编程 API（二次开发）](#9-编程-api二次开发)
10. [环境变量](#10-环境变量)
11. [离线一键包](#11-离线一键包)
12. [已知限制与排障](#12-已知限制与排障)

---

## 1. 核心能力

两大诉求及其实现机制：

| 诉求 | 实现机制 |
| --- | --- |
| ① 函数 + 变量**找的全** | libclang 抽取器（`luoshu-extract`）遍历完整 AST，捕获函数/方法/构造/析构/变量/字段/参数/类/结构体/联合/枚举/枚举常量/typedef/命名空间/模板实例化，一个不漏 |
| ② 调用链路**准确性与完整性高** | 三级解析：`direct`（AST 直接调用，确定）+ `virtual-cha`（虚函数 CHA 分派，保守完整）+ `indirect-svf`（SVF Andersen 指针分析，函数指针/回调精确解析） |

每条调用边都标注来源类型（见 [§6](#6-边类型与符号类型)），可解释、可按类型过滤。

---

## 2. 环境要求

- **操作系统**：Linux（SVF 仅完整支持 Linux/macOS）；开发环境用 WSL2 Ubuntu 24.04。
- **Node.js**：22.x（内置 `node:sqlite`，零原生依赖）。
- **原生工具链**（索引阶段需要）：
  - `clang-18` / `clang++-18` / `llvm-link-18` / `llvm-config-18`（LLVM 18，版本需一致）
  - `luoshu-extract`（libclang 抽取器，随仓库编译）
  - `svf-bridge`（SVF Andersen，仅 `--svf` 需要）

> 离线包（[§11](#11-离线一键包)）已捆绑以上全部，目标机无需自行安装。

---

## 3. 安装

### 3.1 源码构建（开发）

```bash
# 前置：WSL2 Ubuntu 24.04，Node 22（见 .dev/setup-node.sh）
pnpm install

# 安装原生工具链
bash .dev/setup-llvm.sh    # clang-18 / llvm-18-dev / lld-18（清华镜像）
bash .dev/setup-svf.sh     # 克隆 SVF 3.4（gitclone.com 镜像）
bash .dev/build-svf.sh     # 编译 svf-bridge（几分钟）
# 编译 libclang 抽取器
bash .dev/build-extract.sh # 产物 packages/clang/native/luoshu-extract

# 验证
pnpm cli toolchain         # [ok] clang 18.1.3 / LLVM 18.1.3
```

### 3.2 离线一键包（生产 / 脱网）

```bash
sudo bash install-onekey.sh     # 解包到 /opt/luoshu + 软链 /usr/local/bin/luoshu
luoshu toolchain                # 验证
```

详见 [§11](#11-离线一键包)。

---

## 4. 快速开始

```bash
# 索引一个 C/C++ 项目
luoshu index <项目目录>             # 符号 + 直接/虚调用
luoshu index <项目目录> --svf       # 叠加 SVF，补齐函数指针间接调用
luoshu index <项目目录> --headers   # 额外索引 .h/.inl 头文件（纯头文件库自动启用）

# 查询
luoshu symbols <项目目录>                       # 全量符号
luoshu callees <项目目录> main                  # main 调用了谁
luoshu callers <项目目录> handler_a             # 谁调用了 handler_a
luoshu chain   <项目目录> main handler_a        # main -> handler_a 的调用路径
luoshu reach   <项目目录> main                  # main 可达的全部函数
luoshu reach   <项目目录> --entries            # 从所有识别入口出发的可达子图
luoshu flow    <项目目录> list_sum             # 变量 def-use / 数据流
luoshu entries <项目目录>                     # 识别入口点（main/操作表/导出符号等）
luoshu export  <项目目录> --out dump.ndjson     # 全量导出 NDJSON（9 张表）
luoshu status  <项目目录>                      # 图谱健康检查（schema/TU 解析/解析率）
luoshu stats   <项目目录>                       # 图谱统计
luoshu toolchain                                # 工具链自检
```

以仓库自带 `examples/demo` 为例，`--svf` 索引后：

```
luoshu chain examples/demo main handler_a
main -> handler_a 共 1 条路径:
路径 1 (3 步):
  main
    <-[direct] run_engine @…/main.cpp:14
      <-[indirect-svf] handler_a @…/engine.c:11
```

其中 `run_engine -> handler_a` 是 `indirect-svf` 边：函数指针 `g_cb` 经 `register_callback(handler_a)` 注册后被 SVF 精确解析，调用链不中断。

---

## 5. 命令参考

所有命令形式为 `luoshu <command> [参数]`。

### 5.1 `index` — 构建图谱

```
luoshu index <project> [--svf] [--headers] [--clang <path>] [--name <n>]
```

| 参数 | 说明 |
| --- | --- |
| `<project>` | 项目目录（自动探测编译参数，见 [§7](#7-编译数据库与启发式发现)） |
| `--svf` | 运行 SVF Andersen 指针分析，补齐函数指针/回调等间接调用边 |
| `--headers` | 额外把 `.h/.hpp/.hh/.hxx/.inl` 头文件当作翻译单元索引（用于纯头文件库，或 `.inl` 未被任何 TU 包含的场景） |
| `--clang <path>` | 指定 clang 路径（优先级高于环境变量） |
| `--name <n>` | 图谱命名（默认 `default`），用于同一项目多份图谱 |

示例：

```bash
luoshu index ./myproj                 # 仅 AST 前端
luoshu index ./myproj --svf           # AST + SVF
luoshu index ./myproj --headers       # 额外索引 .h/.inl 头文件
luoshu index ./myproj --name kernel   # 存为 .luoshu/kernel.graph.db
```

> **头文件 / `.inl` 索引**：`.inl` 文件的函数定义通常由某个 `.c/.cpp` 通过 `#include` 引入，此时会随该翻译单元自动被索引（符号位置指向 `.inl` 文件本身）。
> 若项目**没有任何 `.c/.cpp` 翻译单元**（纯头文件库），或 `.inl` 未被任何 TU 包含，索引会自动进入「头文件模式」——用 `-x c++-header` / `-x c-header` 把 `.h/.inl` 本身当作 TU 解析（主语言解析失败会自动换另一种语言重试）。
> 已有编译单元的项目如需额外收录头文件，显式加 `--headers`。

输出：

```
[index] 项目: /abs/myproj
[index] clang: Ubuntu clang version 18.1.3 (1ubuntu1)
[index] 编译参数来源: compile_commands.json (…) ，共 4 个翻译单元
[index] 解析进度 4/4
[index] 完成 0.1s: 57 符号, 27 调用边 (direct=18, virtual-cha=4, indirect-svf=5)
[index] 图谱已保存: /abs/myproj/.luoshu/default.graph.db
```

> SVF 失败不会中断索引——会打印 `[index] SVF 失败，跳过（仍保留 AST 结果）` 并继续保存 AST 结果。

### 5.2 `symbols` — 列出符号

```
luoshu symbols <project> [--kind <k>] [--name <子串>] [--limit <n>]
```

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--kind <k>` | 按符号种类过滤（见 [§6.2](#62-符号类型-symbolkind)） | 全部 |
| `--name <子串>` | 名字/全限定名包含子串 | 全部 |
| `--limit <n>` | 最多列出条数 | 200 |

输出每行：`种类 全限定名  文件:行:列`，声明符号追加 `(decl)`，虚方法追加 `[virtual]`。

```bash
luoshu symbols ./myproj --kind Function --name handler --limit 10
```

### 5.3 `callees` — 某函数调用了谁

```
luoshu callees <project> <function> [--kinds ...] [--system] [--same-tu]
```

输出每行：`被调者全限定名  [文件:行]  direct×N virtual×N indirect×N`；外部/系统被调者会带 `[外部]` 标记。

```bash
luoshu callees ./myproj main
luoshu callees ./myproj run_engine --kinds indirect-svf   # 只看函数指针间接调用
luoshu callees ./myproj main --system                     # 含外部/系统调用
luoshu callees ./myproj main --same-tu                    # 只看同一文件内的调用
```

### 5.4 `callers` — 谁调用了某函数

```
luoshu callers <project> <function> [--kinds ...] [--system] [--same-tu]
```

输出每行：`调用者全限定名  [文件:行]`。

### 5.5 `chain` — 调用路径

```
luoshu chain <project> <from> <to> [--kinds ...] [--system] [--same-tu] [--max-depth N] [--limit N]
```

BFS 逐层扩展 + 单条路径内去环，返回 `from -> to` 的全部调用路径（含每步边类型与调用点）。

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--max-depth N` | 路径最大长度（步数） | 16 |
| `--limit N` | 最多返回路径条数 | 100 |

### 5.6 `reach` — 可达子图

```
luoshu reach <project> [<function> | --entries] [--kinds ...] [--system] [--same-tu] [--max-depth N]
```

正向 BFS 求某函数可达的全部函数与边数。`--entries` 不给函数名，改为从 `entries` 识别出的全部入口出发，返回它们的并集（入口本身的 `kind/source/confidence` 见 §5.12）。

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--max-depth N` | 最大深度 | 64 |
| `--entries` | 从所有入口出发（如 `process` 入口与 `lib-api` 操作表项） | 关闭 |
| `--kinds ...` | 边类型过滤 | 全部 |
| `--system` | 含外部/系统符号 | 关闭 |
| `--same-tu` | 只看同一文件内的边（近似不跨 TU） | 关闭 |

示例（`examples/demo`）：

```bash
luoshu reach examples/demo --entries
# 从 3 个入口出发可达 17 个函数（21 条边）
luoshu reach examples/demo --entries --same-tu   # 3 个函数（2 条边）
luoshu reach examples/demo --entries --system    # 18 个函数（23 条边）
```

`--entries --json` 时 `data` 含 `functions[]` 与 `edges[]`（符号/边字段与查询结果一致），`meta` 在顶层给出 `entry_count/function_count/edge_count/max_depth`。

### 5.7 `stats` — 图谱统计

```
luoshu stats <project>
```

输出符号总数、函数类符号数、各类边数、继承边数、翻译单元数、clang/SVF 版本、按种类的符号分布。

### 5.8 `toolchain` — 工具链自检

```
luoshu toolchain
```

输出 `[ok] clang 18.1.3 / LLVM 18.1.3`（失败返回 `[fail]` 与退出码 1）。

### 5.9 查询通用选项

`callees` / `callers` / `chain` / `reach` 均支持：

| 选项 | 说明 |
| --- | --- |
| `--kinds direct,virtual-cha,indirect-svf` | 按边类型过滤（逗号分隔，可只给一种） |
| `--system` | 显示外部/系统调用（默认隐藏项目外符号，如系统头中的函数；`symbols` 命令同义） |
| `--same-tu` | 只看「同一文件内」的调用（近似「不跨 TU」；跨文件调用被过滤） |

### 5.10 `<function>` 定位规则

`<function>` 可为以下任一形式：

1. **USR**（Clang Unified Symbol Resolution，精确唯一）
2. **全限定名**（如 `Shape::describe`、`ns::Class::method`）
3. **裸函数名**（如 `main`，若有多个同名重载会报歧义并列出候选）

### 5.11 `flow` — 变量 def-use / 数据流

```
luoshu flow <project> <function|variable> [变量名] [--var <name>] [--json] [--ndjson]
```

先按函数定位（§5.10）；解析不到函数时把第一个位置参数当变量名，跨函数查数据流。第二个位置参数或 `--var` 可限定变量。

| 参数 | 说明 |
| --- | --- |
| `<function>` | 函数名/全限定名/USR |
| `[变量名]`、`--var <name>` | 只看该变量的数据流 |
| `--json` | 输出单个 JSON 对象 |
| `--ndjson` | 每行一条数据流，便于管道/落库 |

人类可读输出按变量分组，每条：`kind  file:line:col  stmt=<stmt_kind> [base=<基变量> field=<字段>]`。

- `kind` 8 种：`def`、`use`、`return`、`deref`、`read-field`、`write-field`、`array-index`、`call-arg`。
- `stmt_kind` 6 种：`expr`、`decl-init`、`assign`、`compound-assign`、`return`、`param`。
- `read-field` / `write-field` 额外带 `base_var` 与 `field_text`（如 `base=p field=p->value`）。

JSON 顶层：`{schema_version:"1", command:"flow", ok, project, function, data[], meta:{total,var}}`；`data` 每项 `func_usr, var_usr, var_name, kind, file, line, col, stmt_kind, base_var, field_text`。`--ndjson` 每行 `type:"dataflow"`，字段同上。

示例（`examples/demo`）：

```bash
luoshu flow examples/demo list_sum
# list_sum 的 def-use（13 行）:
#   head:
#     def  …/linked_list.c:15:40  stmt=param
#     use  …/linked_list.c:17:28  stmt=expr
#   p:
#     read-field  …/linked_list.c:19:21  stmt=expr base=p field=p->value
luoshu flow examples/demo list_sum --var p    # 7 行，仅 p
```

退出码：`0` 有输出（可为空）；`2` 用法错误或无结果（如 `flow examples/demo no_such_thing`）；`1` 运行错误（图谱缺失等）。

### 5.12 `entries` — 识别入口点

```
luoshu entries <project> [--kinds <k1,k2>] [--json] [--ndjson]
```

入口 `kind` 8 类：`process`、`syscall`、`ioctl`、`netlink`、`lib-api`、`exported-symbol`、`test`、`user-defined`。

判定优先级从高到低（命中即停，后一类不覆盖前一类）：

1. 用户配置 `luoshu.entries.json`（`kind` 可自定义，`confidence=high`）
2. `main`/`wmain`/`WinMain`（`process`，`high`）
3. 操作表（`op-table:<表名>`，`lib-api`/`ioctl`/`netlink`，`medium`）
4. `EXPORT_SYMBOL` 导出符号（`exported-symbol`，`high`）
5. 命名模式与 `^test_` 前缀（`test`，`low`）

`source` 记录命中规则（如 `op-table:g_ops`）。完整规则见 [入口点规则文档](../engineering/entry-rules.md)。

输出每行：`name  kind=<kind>  source=<source>  confidence=<high|medium|low> [file:line]`，末尾 `(共 N 个入口)`。
JSON 顶层：`{schema_version:"1", command:"entries", ok, project, data[], meta:{total,kinds}}`；`data` 每项 `func_usr, name, kind, source, confidence, file, line`；`--ndjson` 每行 `type:"entry"`。

示例：

```bash
luoshu entries examples/demo
# op_recv  kind=lib-api  source=op-table:g_ops  confidence=medium [ …/fn_ptr_table.c:14]
# op_send  kind=lib-api  source=op-table:g_ops  confidence=medium [ …/fn_ptr_table.c:10]
# main     kind=process  source=main           confidence=high   [ …/main.cpp:10]
# (共 3 个入口)
luoshu entries examples/demo --kinds lib-api   # 2 个
```

退出码：`0` 正常；`2` 用法错误或 `--kinds` 非法取值；`1` 运行错误。

### 5.13 `export` — 全量导出 NDJSON

```
luoshu export <project> [--name <graph>] [--format ndjson] [--tables <a,b>] [--nodes] [--edges] [--out <path>]
```

导出图谱 9 张逻辑表（行数/`schema_version` 与库内校验）：

| 逻辑表 | 对应数据 | 内容 |
| --- | --- | --- |
| `symbols` | `symbols` | 符号 |
| `refs` | `call_edges` | 调用边（`kind` 含 `external-entry` 占位边） |
| `inherits` | `inherit_edges` | 继承边 |
| `tus` | `translation_units` | 翻译单元及 `status/note` |
| `unresolved` | `unresolved_calls` | 未解析调用点及原因 |
| `bindings` | `param_bindings` | 实参→形参绑定 |
| `points_to` | `points_to` | 指针指向集 |
| `def_use` | `data_flows` | 变量 def-use 数据流 |
| `entries` | `entry_points` | 入口点 |

参数：`--format` 仅支持 `ndjson`；`--tables a,b` 只导指定表；`--nodes` 只导符号、`--edges` 只导边；`--out <path>` 写文件（此时 stdout 为空）。

每行一个 JSON 对象：`{"schema_version":4,"table":"<逻辑表>","row":{...}}`。stderr 打印每表「写入行数（库内 COUNT(*)）」与总数；行数不一致时 exit `1`；库中缺失的表跳过并提示。字段语义见 [数据字典](../engineering/data-schema.md)。

示例：

```bash
luoshu export examples/demo --format ndjson --out /tmp/demo.ndjson
# stderr: [export] symbols（symbols）: 107 行（库内 107）
#         [export] refs（call_edges）: 29 行（库内 29）
#         … [export] 完成: 336 行 / 9 张表，schema_version=4，输出 /tmp/demo.ndjson
wc -l /tmp/demo.ndjson   # 336
head -1 /tmp/demo.ndjson # {"schema_version":4,"table":"symbols","row":{…}}
```

退出码：`0` 成功；`1` 行数校验或写文件失败；`2` 用法错误（如 `--format json`）。

### 5.14 `status` — 图谱健康检查

```
luoshu status <project> [--json] [--strict] [--min-resolve-rate <0~1>]
```

人类可读输出：schema 版本（与当前期望版本对比、是否过期）、生成时间、clang/SVF 版本、符号数（项目内/外部）、按 `kind` 的调用边数、未解析调用点数、参数绑定数、指针指向集数（含未解析）、翻译单元数与 `parse-error` 数、间接调用解析率、质量结论。

| 参数 | 说明 |
| --- | --- |
| `--json` | JSON 输出 |
| `--strict` | 有质量问题（parse-error、schema 过期、解析率低于要求）时 exit `1` |
| `--min-resolve-rate <0~1>` | 要求间接调用解析率不低于该值；越界（如 `2`）exit `2` |

JSON 顶层 `{schema_version:"1", command:"status", ok, project, data}`；`data` 含 `schema_version, expected_schema_version, stale_schema, generated_at, clang_version, svf_version, symbols{total,project,external}, call_edges, unresolved, param_bindings, points_to, translation_units{total,by_status,parse_failures,missing_note}, resolve_rate{resolved,unresolved,rate}, tables, quality{ok,problems}`。

示例：

```bash
luoshu status examples/demo
#   schema_version: 4（当前 4）
#   符号: 107（项目内 106 + 外部 1）
#   翻译单元: 7（ok=7），parse-error 0，缺 note 0
#   间接调用解析率: 33.3%（1/3）
#   质量: OK
luoshu status examples/demo --strict; echo $?                       # 0
luoshu status examples/demo --min-resolve-rate 0.9 --strict; echo $? # 1（33.3% < 90%）
```

坏 TU：`index` 对语法错误不中断，`status` 显示「N 个翻译单元解析失败（status=parse-error）」，`--strict` 返回 `1`；`parse-error` 的 note 保留 clang 首条诊断（如 `bad.c:1:28: expected expression`）。

退出码：`0` 正常；`1` `--strict` 下有质量问题或图谱缺失；`2` 用法/参数错误（如 `--ndjson`）。

---

## 6. 边类型与符号类型

### 6.1 边类型（EdgeKind）

| 值 | 含义 | 置信度 |
| --- | --- | --- |
| `direct` | AST 直接调用 `CallExpr → FunctionDecl` | 确定性最高 |
| `virtual-cha` | 虚函数分派，CHA（Class Hierarchy Analysis）保守给出所有 override | 完整但可能过估 |
| `indirect-svf` | SVF Andersen 指针分析解析函数指针/间接调用 | 精确（受 Andersen field-sensitive 精度限制） |
| `external-entry` | 入口函数的外部调用者占位边（把未知外部调用者聚合到入口） | 占位/近似，不展开外部实现 |

### 6.2 符号类型（SymbolKind）

`Function` / `Method` / `Constructor` / `Destructor` / `Variable` / `Field` / `Parameter` / `LocalVariable` / `Class` / `Struct` / `Union` / `Enum` / `EnumConstant` / `Typedef` / `Namespace` / `Template` / `Macro` / `Unknown`。

> 「函数类符号」= Function + Method + Constructor + Destructor，是 `callees`/`callers`/`chain`/`reach` 可定位的对象。

---

## 7. 编译数据库与启发式发现

索引阶段确定每个翻译单元的编译参数，来源二选一：

### 7.1 `compile_commands.json`（优先，精确）

按以下顺序查找（`<project>` 目录下）：

1. `<project>/compile_commands.json`
2. `<project>/build/compile_commands.json`

解析每个条目的 `command` / `directory` / `file`，提取完整 include 路径、宏定义、语言标准（`cleanFlags` 会剔除 `-c/-o/-M*/-MF*/-MT*` 等产物类参数）。**大型/内核类项目强烈建议先生成 compile_commands.json**（如用 `bear` 或 `gen_compile_commands.py`）。

### 7.2 启发式发现（兜底）

未找到 compile_commands.json 时自动：

- 递归扫描 `.c/.cpp/.cc/.cxx/.c++`（跳过 `node_modules`/`build`/`.git`/`dist`/`out`/`.luoshu`/`vendor` 等目录）
- 收集含头文件的目录作为 `-I`（深度 ≤ 4）
- `.c` 用 `-std=c11`，C++ 用 `-std=c++17`

> 启发式发现不感知宏定义与复杂 include 布局，复杂项目请提供 compile_commands.json。

### 7.3 头文件模式（纯头文件库 / `.inl`）

`.inl` 是常见的「内联实现/模板实现」文件，通常被某个 `.h` 或 `.c/.cpp` 通过 `#include` 引入：

- **被 TU 包含**（最常见）：随翻译单元自动解析，`.inl` 里的符号会正常入图（`file` 指向 `.inl` 本身），无需额外操作。
- **没有任何 `.c/.cpp` 翻译单元**（纯头文件库）：`index` 自动进入头文件模式，把 `.h/.hpp/.hh/.hxx/.inl` 逐个作为 TU 解析（`-x c++-header` / `-x c-header`；主语言解析失败自动切换另一种语言重试）。
- **有 `.c/.cpp` 但 `.inl` 未被包含**：加 `--headers` 显式收录。

头文件模式跳过 SVF 位码分析（头文件不能单独链接为可执行位码）。

---

## 8. 数据模型与存储

### 8.1 存储位置

每个项目的图谱存为 **单个 SQLite 文件**：

```
<project>/.luoshu/<indexName>.graph.db     # indexName 默认 default
```

### 8.2 表结构

| 表 | 内容 |
| --- | --- |
| `symbols` | 符号（usr 主键 + name/kind/qualified_name/file/line/col/mangled_name/is_definition/is_virtual/parent_usr…） |
| `call_edges` | 调用边（caller_usr/callee_usr/kind/file/line/col + 间接调用证据 indirect_var/points_to_set） |
| `inherit_edges` | 继承边（derived_usr/base_usr/access/is_virtual） |
| `translation_units` | 编译单元（file/flags/status/note） |
| `unresolved_calls` | 未解析调用点（caller_usr/callee_raw/site_file/site_line/site_col/reason/tu_file/confidence） |
| `param_bindings` | 参数绑定（caller_usr/callee_usr/call_file/call_line/call_col/arg_index/arg_expr/formal_usr/formal_index/mapping） |
| `points_to` | 指针指向集（edge_id/caller_usr/var_usr/field_path/pts_json/context/tu_file/unresolved） |
| `data_flows` | 变量 def-use（func_usr/var_usr/var_name/kind/file/line/col/stmt_kind/base_var/field_text） |
| `entry_points` | 入口点（func_usr/name/kind/source/confidence/file/line） |
| `meta` | 元信息（projectRoot/generatedAt/clangVersion/schemaVersion/edgeStats/symbolStats；svfVersion 仅启用 SVF 时写入） |

索引为 **原子覆盖重写**（`BEGIN IMMEDIATE` → DROP+CREATE+INSERT → `COMMIT`，失败回滚）。

### 8.3 核心类型

```ts
interface Symbol {
  usr: string;              // Clang USR，跨 TU 唯一键
  name: string;
  qualifiedName: string;    // ns::Class::method
  kind: SymbolKind;
  file: string; line: number; col: number; endLine: number; endCol: number;
  linkage: 'external' | 'internal' | 'none';
  mangledName?: string;     // Itanium ABI，与 LLVM/SVF 对齐
  isDefinition: boolean;
  isImplicit?: boolean; isTemplateInstantiation?: boolean; fromMacro?: boolean;
  typeText?: string; isConst?: boolean; isConstexpr?: boolean;
  storageClass?: string; signature?: string;
  isVirtual?: boolean; isPureVirtual?: boolean; isStaticMethod?: boolean;
  parentUsr?: string;       // 所属类/命名空间
  templateArgs?: string[];
}

interface CallEdge {
  callerUsr: string; calleeUsr: string;
  kind: EdgeKind;               // direct | virtual-cha | indirect-svf
  callSite: { file: string; line: number; col: number };
  indirectVia?: { var: string; value?: string; pointsToSet?: string[] };
}

interface InheritEdge {
  derivedUsr: string; baseUsr: string;
  access: 'public' | 'protected' | 'private';
  isVirtual?: boolean;
}
```

---

## 9. 编程 API（二次开发）

查询引擎在 `@luoshu/core`，纯 TypeScript、平台无关，可在其他程序里直接调用。

```ts
import { CallGraph } from '@luoshu/core';
import { GraphStore, projectPaths } from '@luoshu/store';

const { graphFile } = projectPaths('/abs/proj');
const graph = new CallGraph(new GraphStore(graphFile).load());
const q = new QueryEngine(graph);
```

### 9.1 `CallGraph`（图索引）

```ts
graph.symbol(usr): Symbol | undefined
graph.resolveFunction(nameOrUsr): Symbol[]      // 按 USR/名字/全限定名解析函数
graph.allFunctions(): Symbol[]
graph.edgesFrom(usr, kinds?): CallEdge[]        // 出边
graph.edgesTo(usr, kinds?): CallEdge[]          // 入边
graph.directBases(usr): string[]
graph.allBases(usr): Set<string>                // 基类传递闭包
graph.allDerived(usr): Set<string>              // 派生类传递闭包
graph.chaTargets(virtualMethodUsr): string[]    // 虚函数所有 override
```

### 9.2 `QueryEngine`（查询）

```ts
q.callees(fUsr, opts?): CalleeResult[]          // { callee, edges, byKind }
q.callers(fUsr, opts?): CallerResult[]          // { caller, edges, byKind }
q.chain(fromUsr, toUsr, opts?): CallPath[]      // { nodes, edges, kinds }
q.reachable(fromUsr, opts?): { functions, edges }
q.hiddenExternalCallees(fUsr, opts?): number    // 默认被隐藏的外部/系统被调者数量
q.hiddenExternalCallers(fUsr, opts?): number    // 默认被隐藏的外部/系统调用方数量
```

```ts
interface QueryOptions {
  edgeKinds?: EdgeKind[];      // 过滤边类型，默认全部
  includeSystem?: boolean;     // 是否包含外部/系统符号，默认 false
  crossTu?: boolean;           // 是否跨 TU（传 false 只看同一文件内调用），默认 true
  maxDepth?: number;           // chain 默认 16，reach 默认 64
  limit?: number;              // chain 路径条数，默认 100
}
```

> 结果中的 `byKind` 为 `{ direct, 'virtual-cha', 'indirect-svf' }` 计数；`CallPath.edges[k].kind` 标注每步边类型，`callSite` 给出精确调用点。

---

## 10. 环境变量

| 变量 | 作用 |
| --- | --- |
| `LUOSHU_CLANG` | 指定 clang 路径，优先级最高（覆盖 `--clang` 与默认 `clang-18`） |
| `LUOSHU_HOME` | 离线包安装根（默认 `/opt/luoshu`），用于定位 `native/luoshu-extract`、`svf/svf-bridge`、`lib/extapi.bc` |

---

## 11. 离线一键包

面向脱网 Linux 生产环境（x86_64，glibc ≥ 2.17，即 CentOS 7+）。

```bash
sudo bash install-onekey.sh      # 解包到 /opt/luoshu + 软链 /usr/local/bin/luoshu
luoshu toolchain                 # 验证
luoshu index <项目> --svf        # 正常使用，无需网络
```

自包含原理：

- 捆绑 Node 22.17.0、clang/LLVM 18 工具链、libclang 抽取器、SVF(Andersen) 桥接、全部动态库、系统头文件。
- 在 Ubuntu（glibc 2.39）上构建，通过 `patchelf --force-rpath` 改写 ELF 解释器与 `DT_RPATH`，捆绑 glibc 运行时，使 CentOS 7（glibc 2.17）也能直接运行。
- 安装前缀固定 `/opt/luoshu`（patchelf 改写的是绝对路径，移动目录需重建）。

已验证：`centos:7` 容器内 `index`（57 符号/22 边）与 `index --svf`（57 符号/27 边，含 `run_engine → handler_a/handler_b` 函数指针回调）全通过。

---

## 12. 已知限制与排障

### 12.1 已知限制

- **间接调用受 Andersen 精度限制**：`static const struct` 数组字段内的函数指针、以及调用点不在被索引 TU 内（如内核 workqueue 的 `work->func()`）的间接调用，SVF 可能无法解析。真实内核 rxrpc 验证中 2449 个间接调用点仅解出 121 条边（详见 `docs/delivery/validation/rxrpc.md`）。
- **外部/系统符号**：项目代码调用的系统头/内核/第三方库函数（如 `refcount_read`、`printf`、`__wake_up`）会以 `isExternal: true` 的轻量符号入图（仅含声明位置与类型），用于消除「悬空调用边」；查询默认隐藏，`--system` 显示。这类符号只描述「调用了它」，不展开其内部实现。
- **模板实例化**：libclang 抽取器不产出隐式模板实例化的独立符号（`maximum<int>` 等），但调用边完整。
- **宏函数**：不生成独立符号（`fromMacro` 字段保留但抽取器当前不填充）。
- **头文件 / `.inl`**：被翻译单元 `#include` 的 `.inl` 随 TU 自动索引；**纯头文件库自动进入头文件模式**，已有编译单元的项目需显式 `--headers`。头文件模式跳过 SVF 位码分析。
- **仅 x86_64**：离线包仅支持 x86_64，ARM 需重新构建。
- **同一 TU 判定**：`--same-tu` / `crossTu:false` 以「调用方与被调方声明/定义在同一文件」近似同一翻译单元（抽取器不记录符号所属 TU）。**跨 TU 可达性尚未实现**，`reach --entries --same-tu` 只是按文件近似。
- **间接调用解析率低**：`status` 会给出真实解析率（demo 33.3%，1/3；rxrpc 2449 个调用点仅 121 条边，约 4.9%）；`--min-resolve-rate` 可设门槛，低于要求时 `--strict` 退出 1。不要据此认为图谱不可用，直接调用与 CHA 结果仍然完整。
- **坏翻译单元**：`index` 对语法错误不中断，问题 TU 记 `status=parse-error` 并在 `note` 保留 clang 首条诊断；`status --strict` 会因此退出 1。若希望索引阶段直接失败，目前没有 `--fail-on-error` 开关（后续需求）。
- **schema 兼容**：图谱文件带 `schema_version`（当前 4）；旧版本图谱打开时 `status` 显示 `stale_schema` 并提示重新 `index`，升级后不要复用旧库。`export` 只支持 NDJSON，schema 版本写在每行 `schema_version` 字段。

### 12.2 排障

| 现象 | 处理 |
| --- | --- |
| `未找到图谱 … 请先运行 luoshu index` | 先对该项目执行 `index` |
| `函数名有歧义，请用全限定名或 USR` | 用 `symbols` 找到全限定名，或直接传 USR |
| `[index] SVF 失败，跳过（仍保留 AST 结果）` | 检查 bitcode 生成日志（通常为编译参数缺失，如 include 路径），或仅用 AST 结果 |
| `[index] 提示: 未找到 libclang 抽取器` | 运行 `bash .dev/build-extract.sh` 编译抽取器 |
| 大型项目内存不足（ast-dump 回退时） | 确保有 `luoshu-extract`（优先使用），或提供 compile_commands.json |
| `toolchain [fail]` | 检查 clang/llvm 是否安装、版本是否 18.x，或用 `LUOSHU_CLANG` 指定 |
| `status` 显示 `parse-error N` | 看该 TU 的 `note` 修语法/头文件；修复后重新 `index` |
| `status` 显示 `stale_schema` | 图谱由旧版本生成，重新运行 `luoshu index`（旧库不向下兼容） |
| `export` 报「行数校验失败」 | 导出期间库被修改或表损坏；重新 `index` 后再导出 |
| `status --min-resolve-rate` 退出 1 | 解析率低于要求，先看 `unresolved` 原因（ptr-field/ambiguous-name），必要时 `--svf` 索引 |

---

## 附：相关文档

- 设计文档：[docs/design/system-design.md](../design/system-design.md)
- 数据字典（export 行格式）：[docs/engineering/data-schema.md](../engineering/data-schema.md)
- 入口点规则：[docs/engineering/entry-rules.md](../engineering/entry-rules.md)
- flow / entries / reach --entries 使用指南：[docs/engineering/flow-entries-guide.md](../engineering/flow-entries-guide.md)
- 内核 rxrpc 验证报告：[docs/delivery/validation/rxrpc.md](../delivery/validation/rxrpc.md)
- 项目总览：[README.md](../../README.md)
