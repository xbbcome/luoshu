---
title: 洛书系统设计
status: active
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-03
scope: 系统目标、技术选型、总体架构、数据模型（schema v4）、索引流水线、查询引擎（含 flow/entries/reachability）与验证策略
related: [requirements/2027-Q1.md, guides/usage-guide.md, engineering/data-schema.md]
supersedes: null
superseded_by: null
code: packages/{core,clang,svf,store,cli}/src
---

# 洛书 · C/C++ 代码图谱工具 — 设计方案

> 底座：Clang + LLVM + SVF；编排/构建语言：Node.js（TypeScript）
> 两大核心诉求：**① 函数 + 变量找的全；② 调用链路准确性与完整性高**

---

## 1. 目标与诉求拆解

| 诉求 | 含义 | 技术落点 |
|---|---|---|
| 符号**找的全** | 每个翻译单元（TU）内的函数、变量、类、方法、枚举、typedef、宏展开后符号、模板实例化、隐式声明，一个不漏 | Clang **完整 AST**（`-ast-dump=json` 或 libclang C API） |
| 调用链路**准** | 直接调用、虚函数分派、函数指针/回调、成员函数指针等都被**正确**解析到目标 | Clang AST（直接）+ 类层次分析 CHA（虚）+ SVF 指针分析（间接） |
| 调用链路**全** | 不因间接调用而断链；跨 TU、跨库、回调链路完整 | SVF 全程序（WPA）Andersen 指针分析 |

**核心结论**：仅靠 AST 或仅靠 grep/ctags 都无法同时满足两条诉求——
- grep/ctags/LSP 索引：漏宏展开符号、漏模板实例、漏隐式声明 → **找不全**；
- 纯 AST 调用图：只能拿到直接调用与保守的 CHA 虚函数近似，函数指针会**断链**；
- 因此采用 **Clang AST（符号全量 + 直接/虚调用）+ SVF 指针分析（间接调用）** 的组合。

---

## 2. 技术选型与理由

### 2.1 为什么底座是 Clang + LLVM + SVF
- **Clang**：语义完备的 C/C++ 前端。其 AST 覆盖每个 `Decl`/`Stmt`，`-ast-dump=json` 直接输出完整机器可读 AST，**无需自建 C++ 解析桥即可获得全量符号**。
- **LLVM IR（bitcode）**：Clang 与 SVF 之间的统一中间表示。全程序 bitcode（`llvm-link`）是跨 TU 分析的基础。
- **SVF**：业界领先的稀疏值流分析框架，提供 Andersen 指针分析 + 调用图构造，是解析**间接调用（函数指针）**的事实标准。

### 2.2 为什么用 Node.js 编排
- 原生后端（clang/svf）作为独立进程被 Node 调用，通过 **JSON 流**交换数据；
- Node 负责：compile_commands 解析、并发调度多 TU、AST JSON 解析、图合并去重、入口规则、持久化、查询；
- 类型系统（TypeScript）贯穿全链路，保证数据契约一致。

### 2.3 运行环境
- **原生后端**：Linux（本仓库在 WSL2 Ubuntu 24.04 + LLVM 18 + SVF）或 Docker。SVF 官方仅完整支持 Linux/macOS。
- **Node 侧**：可在 Windows 或 WSL 运行；通过适配层调用 clang/svf。推荐全链路在 WSL 内（版本一致，避免 bitcode 跨版本不兼容）。

---

## 3. 整体架构

```
                     ┌───────────────────────────────────────────────┐
   C/C++ 源码        │              Node.js 编排层（TS）               │
 ┌─────────────┐     │                                               │
 │ compile_    │────▶│ ① 编译数据库解析 → 每文件精确编译参数           │
 │ commands.json│    │    (include 路径 / 宏 / 语言标准)              │
 └─────────────┘     │                                               │
                     │ ② 抽取（native libclang，优先）                 │
 ┌─────────────┐     │   符号/宏常量/typedef/模板实参/初始化目标        │
 │  .c/.cpp/.h │────▶│   直接/虚调用边、未解析点、实参绑定、def-use     │
 └─────────────┘     │   操作表入口提示；缺失时回退 -ast-dump=json     │
                     │ ③ SVF 后端（可选 --svf）                        │
                     │   全程序 Andersen → 间接调用边 + points_to      │
                     │ ④ 合并去重（USR 为键）+ 入口规则引擎             │
                     │   补 <external> 占位边                          │
                     │ ⑤ 图存储（SQLite schema v4，node:sqlite）        │
                     │ ⑥ 查询引擎（chain/reach/flow/entries）           │
                     └───────────────┬───────────────────────────────┘
                                     ▼
     CLI: index / symbols / callees / callers / chain / reach / flow
          / entries / stats / toolchain / export / status
```

**数据流**：`源码 → (compile_commands) → clang(libclang 抽取 / ast-dump 回退) → [可选 SVF] → 合并 + 入口规则 → SQLite → 查询`

P1 增补：索引阶段除符号与调用边外，还产出三类分析数据——C-03 过程内 def-use（native 与 AST 两条实现）、C-04 指针指向集（初始化器目标 + SVF）、C-06 入口点（规则引擎 + `<external>` 占位边）。

---

## 4. 数据模型

### 4.1 符号（Symbol）
以 Clang **USR（Unified Symbol Resolution）** 作为跨 TU 唯一键，保证同一实体（声明/定义分属不同文件）去重合并。

```ts
type SymbolKind =
  | 'Function' | 'Method' | 'Constructor' | 'Destructor'
  | 'Variable' | 'Field' | 'Parameter' | 'LocalVariable'
  | 'Class' | 'Struct' | 'Union' | 'Enum' | 'EnumConstant'
  | 'Typedef' | 'Namespace' | 'Template' | 'Macro';

interface Symbol {
  usr: string;              // 唯一键
  name: string;
  qualifiedName: string;    // ns::Class::method
  kind: SymbolKind;
  file: string;             // 定义文件绝对路径
  line: number; col: number; endLine: number; endCol: number;
  linkage: 'external' | 'internal' | 'none';   // external=可跨TU，internal=static/匿名
  mangledName?: string;     // Itanium ABI mangled name（与 SVF 对齐）
  isDefinition: boolean;
  isExternal?: boolean;     // 项目外符号，仅为消除悬空边而合成
  isImplicit?: boolean;     // 编译器隐式生成
  isTemplateInstantiation?: boolean;
  fromMacro?: boolean;      // 宏展开产生（宏常量节点）
  typeText?: string;
  isConst?: boolean; isConstexpr?: boolean; storageClass?: string;
  signature?: string; isVirtual?: boolean; isPureVirtual?: boolean; isStaticMethod?: boolean;
  parentUsr?: string;       // 所属类/命名空间
  templateArgs?: string[];  // 模板实参（实例化）或模板形参名（模式）
  // P1（C-04/C-05）
  pointsToSet?: string[];   // 初始化器可静态确定的函数目标 USR（低置信线索）
  underlyingType?: string;  // typedef/using 的底层类型
  typedefChain?: string[];  // typedef 展开链
  signatureInfo?: SignatureInfo; // 规范化函数签名（参数/返回类型）
}
```

### 4.2 调用边（CallEdge）
每条边标注**解析来源与置信度**，让调用链查询结果可解释：

```ts
type EdgeKind = 'direct' | 'virtual-cha' | 'indirect-svf' | 'external-entry';

interface CallEdge {
  callerUsr: string;        // 调用方函数；external-entry 边固定为 '<external>'
  calleeUsr: string;        // 被调用函数
  kind: EdgeKind;           // direct=AST确定 / virtual-cha=CHA保守 / indirect-svf=指针分析 / external-entry=入口占位
  callSite: { file: string; line: number; col: number };
  confidence: 'high' | 'medium' | 'low' | 'none';
  pointsToSet?: string[];   // 该调用点可达的目标函数 USR 集合（空数组=有调用点但无已知目标）
  indirectVia?: { var: string; value?: string; pointsToSet?: string[] };
}
```

`external-entry` 边表示入口在进程/子系统之外被调用（argv、syscall 表、socket 操作表等），只参与入口展示与可达性起点，不代表真实源码调用点。

### 4.3 类层次（ClassHierarchy）
用于 CHA 虚函数解析：`class → baseClasses[]`、`class → vtableFunctions[]`、`method → overrides[]`。

### 4.4 存储模型（SQLite schema v4）

持久化为单文件 SQLite（`node:sqlite`，零原生依赖），路径 `<projectRoot>/.luoshu/<indexName>.graph.db`。建库时先 DROP 后 CREATE，并在 `BEGIN IMMEDIATE`…`COMMIT` 事务内整库重写，保证读到的图谱要么是旧版完整库、要么是新版完整库。

**版本演进**：`SCHEMA_VERSION = 4`。语义：v1/v2 = 早期符号与调用边；v3 = C-01/C-02/C-04/C-05（`unresolved_calls`、`param_bindings`、`points_to`、`symbols` 新列）；v4 = v3 + C-03/C-06（`data_flows`、`entry_points`）。源码中 v3 未单独发布，真实升级路径是 v2→v4。`meta.schema_version` 记录建库版本；`load()` 遇到版本缺失或低于当前版本的库时按「只读降级」处理：缺的表按空数组读出（`pointsTo`/`dataFlows`/`entryPoints` 为 `[]`），在 `meta.migrationHint` 提示重新运行 index，**不自动迁移、不改写旧库**。

表清单（与 `packages/store/src/store.ts` 的 DDL 一致）：

| 表 | 主要列 | 用途 |
|---|---|---|
| symbols | usr(PK)、name、qualified_name、kind、file/line/col/end_line/end_col、linkage、mangled_name、is_definition、is_implicit、is_external、is_template_instantiation、from_macro、type_text、is_const、is_constexpr、storage_class、signature、is_virtual、is_pure_virtual、is_static_method、parent_usr、template_args、points_to_set、underlying_type、typedef_chain、signature_info | 全量符号（C-01/C-04/C-05/C-06） |
| call_edges | id、caller_usr、callee_usr、kind、file/line/col、indirect_var、indirect_value、points_to_set、confidence | 调用边（direct/virtual-cha/indirect-svf/external-entry） |
| unresolved_calls | id、site_file/line/col、caller_usr、callee_raw、reason、tu_file、confidence | 未解析调用点（C-01） |
| param_bindings | id、caller_usr、callee_usr、call_file/line/col、arg_index、arg_expr、formal_usr、formal_index、mapping | 实参↔形参绑定（C-02） |
| points_to | id、edge_id、caller_usr、var_usr、field_path、pts_json、context、tu_file、unresolved | 指针指向集（C-04；context=init/边类型） |
| data_flows | func_usr、var_usr、var_name、kind、file/line/col、stmt_kind、base_var、field_text | 过程内 def-use（C-03，8 种 kind） |
| entry_points | func_usr(PK)、name、kind、source、confidence、file、line | 入口点（C-06，8 种类别） |
| inherit_edges | id、derived_usr、base_usr、access、is_virtual | 类层次（CHA） |
| translation_units | file(PK)、flags、status、note | TU 解析状态（ok/parse-error/…，R-04a） |
| meta | key、value | projectRoot、generatedAt、schemaVersion、clangVersion、svfVersion、edgeStats、symbolStats 等 |

索引：`symbols(name/kind/mangled_name/parent_usr)`、`call_edges(caller/callee/kind)`、`unresolved_calls(site/reason/caller)`、`param_bindings(caller+callee/formal/callee)`、`points_to(caller_usr/var_usr)`、`data_flows(func_usr/var_usr/var_name)`、`entry_points(kind)`、`inherit_edges(derived/base)`。

---

## 5. 处理流水线（Index Pipeline）

| 阶段 | 输入 | 工具 | 输出 |
|---|---|---|---|
| ① 编译数据库 | CMake/Bear | Node | 每文件精确 flags（缺失时启发式发现 / 头文件模式） |
| ② 抽取（native，优先） | 每 TU | `luoshu-extract`（libclang C API，只取项目内符号；缺失时回退 `clang -ast-dump=json`） | 符号（含宏常量、typedef 链、签名、模板参数、初始化目标）、direct/virtual-cha 边、继承、未解析点、实参绑定、def-use 行、操作表入口提示，附解析状态与诊断 |
| ②' 抽取（AST 回退） | 每 TU | `clang -ast-dump=json` + `parseAstJson` | 同一数据契约（宏常量节点、模板实参仅 native 路径；def-use 由 TS 解析器第二实现产出，入口提示由 TS 解析器产出） |
| ③ IR 生成 | 每 TU | `clang -emit-llvm -c` | `.bc` |
| ④ 链接 | 全部 `.bc` | `llvm-link` | 全程序 bitcode |
| ⑤ 指针分析 | 全程序 bc | SVF `wpa`（Andersen） | 函数指针→目标、indirect-svf 边、未匹配点、pointsToSet |
| ⑥ 图合并 | ②/②' + ⑤ | Node `merge()` | 统一调用图（USR 去重）+ def-use 去重 + 入口规则引擎求入口 + `<external>` 占位边 |
| ⑦ 持久化 | 图 | SQLite（node:sqlite，零原生依赖） | schema v4 可查询图谱 |

**关键设计——"找的全"的前提是喂对参数**：clang 必须以 `compile_commands.json` 中的精确 flags（`-I`、`-D`、`-std=`）解析每个文件，否则符号缺失/解析失败。工具在缺失编译数据库时提供启发式 fallback（扫描 `-I` 目录、通用系统头），并显式报告每个文件的解析状态。

**头文件 / `.inl` 处理**：`.inl` 常是内联/模板实现文件，被 `.h` 或 `.c/.cpp` 通过 `#include` 引入时随该 TU 自动解析（符号 `file` 指向 `.inl` 本身）。若项目**没有任何 `.c/.cpp` 翻译单元**（纯头文件库），或 `.inl` 未被任何 TU 包含，则以「头文件模式」把 `.h/.hpp/.hh/.hxx/.inl` 本身作为 TU（`-x c++-header` / `-x c-header`，语言按项目推断并在失败时自动切换）；已有编译单元的项目可用 `--headers` 显式追加。

**解析失败（R-04a）与不合并**：native 抽取器在 libclang 开 `KeepGoing` 的同时用 `clang_getNumDiagnostics` 采集错误（最多 3 条：文件/行/列/消息≤200 字），JSON 顶层给出 `status: ok|parse-error` 与 `diagnostics[]`。`index` 命令把该 TU 记为 `parse-error`（`translation_units.note` 存首条诊断），**不把它的符号/边/def-use 并入图谱**（不产不可信数据），并在 SVF 分析前剔除这些 TU（避免不完整 bitcode）；AST 回退路径则以非 0 退出判失败。

**入口规则引擎（C-06）**：`merge()` 收集各 TU 的操作表入口提示后，按五级优先级解析入口（先到先得、置信度降级）：`luoshu.entries.json` 显式配置 → `main`/`wmain`/`WinMain` → 操作表注册（全局/静态变量初始化器里出现的函数地址，按字段名映射 lib-api/ioctl/netlink）→ 内核导出符号（`__UNIQUE_ID_addressable_<name>_<n>`）→ 命名约定（`test_*`、`_start`，最低置信度）。对**没有任何入边**的入口补一条 `callerUsr='<external>'` 的 `external-entry` 占位边（`<external>` 不是真实符号，不参与 BFS 遍历）。

---

## 6. 两大诉求的实现机制

### 6.1 符号全量发现（Clang AST）
- 遍历 AST 中所有 `Decl` 节点：`FunctionDecl`、`VarDecl`、`CXXRecordDecl`、`EnumDecl`、`TypedefDecl`、`NamespaceDecl`、`FieldDecl` 等；
- **宏常量**：native 抽取器扫描项目内 `#define`，只为常量宏建 `Macro` 节点（`fromMacro=true`），函数式宏不建节点（无法给出稳定位置/类型）；AST 回退路径不产宏节点（已知限制）；
- **模板**：`ClassTemplateSpecializationDecl` / 实例化的 `FunctionDecl` 一并采集（含隐式实例化）；native 路径从 clang 的模板实参 API 取实例化符号的 `templateArgs`（如 `maximum<int>` → `['int']`），模板模式符号记录形参名（`['T']`）；AST 回退路径只按 mangled name 采集实例化符号、不填 `templateArgs`（已知限制）；
- **隐式声明**：编译器生成的构造函数/析构函数/运算符也记录，标注 `implicit`；
- 用 `USR` 去重，保证声明与定义、跨 TU 的同一符号只出现一次（定义优先）。

### 6.2 调用链准确性与完整性
四级解析，逐级提升覆盖，边类型标注来源与置信度：

1. **直接调用（direct）**：AST `CallExpr → 被调用 FunctionDecl`，确定性最高，覆盖普通函数调用。
2. **虚函数分派（virtual-cha）**：AST 捕获 `CXXMemberCallExpr`（虚）+ 类层次分析 CHA，把虚调用解析到所有可能的 override 目标（保守但完整）。
3. **间接调用（indirect-svf）**：SVF Andersen 指针分析解析函数指针/回调/成员函数指针，把 `(*fp)()` / `obj->method()` 解析到具体目标，避免断链；边带 `pointsToSet` 作为解析证据。
4. **外部调用者（external-entry）**：C-06 入口占位边，表示入口被进程/子系统之外调用；不表示真实调用点，不参与普通查询的默认展示与 BFS。

**准确性保障**：每条边带 `kind` 与 `confidence`（direct=high、virtual-cha=medium、indirect-svf=low），查询可过滤/降权低置信度边；符号键用 USR + mangled name 与 SVF 的 `llvm::Function` 名对齐；无法解析的调用点全部显式写入 `unresolved_calls`（不静默丢弃）。

### 6.3 过程内 def-use（C-03）
两条实现路径产出一致的数据契约 `DataFlow { funcUsr, varUsr?, varName?, kind, file/line/col, stmtKind?, baseVar?, fieldText? }`，kind 共 8 种：`def` / `use` / `write-field` / `read-field` / `deref` / `array-index` / `call-arg` / `return`。

- **native 路径**：在符号/边遍历之后对函数体做一遍专门 visitor，按「函数源范围」把行归属到调用方，逐类识别赋值（`def`/`write-field`/`array-index`，复合赋值标记 `compound-assign`）、声明初始化（`decl-init`）、形参（`param`）、字段读（`read-field`，带 `baseVar`/`fieldText`）、解引用（`deref`）、数组下标（`array-index`）、调用实参（`call-arg`）、return 表达式（`return`）；行级去重（同函数同位置同类别同变量/字段）。
- **AST 回退路径**：`parseAstJson` 后由 TS 解析器再遍历一遍 JSON AST，用 `idToKey` 把 `referencedDecl` 映射到变量 USR，用源码偏移切片取 `baseVar`/`fieldText` 文本。

两条路径都只做**过程内**直连分析：不跨函数、不做别名/污点/路径敏感求解。

### 6.4 指针指向集与初始化目标（C-04）
- native 抽取器在 pass1 解析全局/静态变量的初始化器，静态可确定时把目标函数 USR 写入 `Symbol.pointsToSet`；字段级初始化列表（`{ .send = op_send, .recv = op_recv }`）单独记录，用于 `ops->field()` 形态的间接调用解析；
- 调用边上的 `pointsToSet` 由该变量的初始化目标或 SVF 结果填充；
- 存储层把「符号初始化目标（context=init）」与「边级指向集（context=direct/virtual-cha/indirect-svf）」统一写入 `points_to` 表（`derivePointsTo`），便于按变量/调用方查询。

---

## 7. 调用链与数据查询引擎

`QueryEngine` 在统一图上提供：

- **callees(f) / callers(f)**：直接调用关系（按边类型分组，边带置信度）；
- **chain(f → g)**：f 到 g 的调用路径（BFS/DFS，可限边类型、`maxDepth`、`limit`、是否同 TU、是否穿透系统库）；
- **reachable(f)**：f 的正向可达子图（BFS，默认 `maxDepth=64`）；
- **reachableFromEntries(opts)**：从全部入口出发的正向可达子图（各入口结果取并集，边按 `caller|callee|kind|file:line:col` 去重；入口函数本身计入；`<external>` 入边不参与 BFS）；
- **dataFlows(f, vars?)**：函数内 def-use 行（读 `data_flows`，按 `func_usr` 过滤；`vars` 按变量名/变量 USR 过滤）；CLI 为 `flow`；
- **entries(kinds?)**：入口清单（读 `entry_points`，可按 8 类过滤）；CLI 为 `entries`。

**数据依赖**：`flow` 只消费 `data_flows`（过程内），与 `points_to` 无直接依赖；`entries` 只消费 `entry_points`（加载时已由 index 的入口规则引擎生成）；`reach --entries` 在 `call_edges` 上做 BFS，与 `points_to` 的连接点是 `call_edges.points_to_set`（`indirect-svf` 边的解析证据）——间接边能否继续扩展取决于 SVF 覆盖。

**限制**：`flow` 只覆盖单个函数体内的直连 def-use，不跨函数、不跨 TU 做污点或路径传播；`reach --entries` 只沿已落库的调用边，间接调用覆盖不足时链会在未解析点断开；`--same-tu` 按文件裁剪边，`--system` 显示项目外符号。

查询选项：`edgeKinds`（边类型）、`includeSystem`（是否含外部/系统符号）、`crossTu`（是否跨 TU，false 时只看同一文件内调用）、`maxDepth`、`limit`；`hiddenExternalCallees/Callers` 给出被默认隐藏的外部符号数量。

> **外部符号（isExternal）**：项目代码调用的系统头/内核/第三方库函数（如 `refcount_read`、`printf`）会以轻量符号入图（仅声明位置与类型），保证调用边不悬空、`callees` 结果完整；查询默认隐藏，`--system` 显示。它们只表示「调用了它」，不展开实现。

输出为带边类型与调用点（file:line）的路径列表，便于人工核对与 IDE 跳转。

---

## 8. 仓库结构（pnpm monorepo）

```
luoshu-code-ds/
├── packages/
│   ├── core/      # 类型 + 图模型 + 调用链/def-use/入口查询引擎（纯 TS，平台无关）
│   ├── clang/     # clang 驱动：compile_commands、libclang 抽取桥、AST JSON 解析、bitcode
│   ├── svf/       # SVF 桥接：C++ shim 构建脚本 + 输出解析 + 间接边
│   ├── store/     # 持久化（SQLite schema v4，node:sqlite 零原生依赖）
│   └── cli/       # CLI：index / symbols / callees / callers / chain / reach / flow /
│                  #      entries / stats / toolchain / export / status
├── .dev/          # 环境构建脚本（LLVM、Node、SVF）
├── examples/      # C/C++ 测试语料（覆盖直接/间接/虚/宏/模板/跨TU/def-use/入口）
└── docs/          # 文档
    ├── requirements/   # 季度需求清单（2027-Q1.md）
    ├── design/         # 系统设计（system-design.md，本文件）
    ├── guides/         # 使用手册（usage-guide.md）
    ├── delivery/       # 验证、对比与发布交付证据
    ├── architecture/   # 单题架构决策（预留）
    └── engineering/    # 文档流程、模板与内部规范（doc-taxonomy.md 等）
```

---

## 9. 验证策略（对两大诉求逐条验收）

构造 `examples/` 语料，覆盖：直接调用、函数指针、回调注册、虚函数多态、纯虚、继承链、宏、模板实例化、跨 TU、static 内部函数、重载、extern、`std::function`，以及 def-use（链表遍历、结构体数组、函数指针表）与入口（main/操作表）场景。

**验收断言**：
1. **找的全**：符号表集合 == 手工预期的完整集合（含宏展开符号、模板实例、隐式函数）；
2. **调用链准**：每条预期调用链路都能查到，且边类型正确（函数指针路径标注 `indirect-svf`，入口占位边标注 `external-entry`）；
3. **调用链全**：间接调用（回调）链路不中断，能完整串起 `register → callback → handler`；
4. **数据层**：`flow` 的 def-use 行与手工标注一致；`entries` 的入口清单与人工断言一致；`reach --entries` 从入口可达的集合可复现。

---

## 10. 实施路线

1. 环境：WSL Ubuntu + LLVM/Clang 18 + Node 22 + SVF（.dev 脚本一键）；
2. `core`：类型 + 图模型 + 查询引擎（纯 TS，先有测试）；
3. `clang`：compile_commands 解析 + libclang 抽取桥 / AST JSON 解析（符号 + 直接/虚调用边 + def-use + 入口提示）；
4. `store`：SQLite 持久化（schema v4）；
5. `cli`：index + 查询命令，**端到端跑通"符号全量 + 直接/虚调用链"**（无需 SVF 即可验收诉求1）；
6. `svf`：C++ 桥接 + 构建脚本 + 输出解析，补齐间接调用，**完成诉求2全链路**；
7. 数据层能力（C-01…C-06）：未解析点、实参绑定、def-use、指向集、模板参数、入口点与可达性；
8. 语料验收 + 文档 + 交付。

> 里程碑：第 5 步完成后，工具已能用 AST 满足"符号全量 + 直接/虚调用链路"；第 6 步叠加 SVF 后，补齐"函数指针/间接调用"这一完整性的最后拼图；第 7 步补齐漏洞发掘所需的程序内数据骨架。

---

## 11. 未实现项与已知限制（P1 之后）

| 项 | 现状 | 影响 |
|---|---|---|
| 跨 TU 可达性/数据流 | 调用边可跨 TU 合并，但 def-use 只做过程内；`reach --entries` 依赖已落库的调用边，间接边能否扩展取决于 SVF 全程序覆盖 | 跨 TU 的精确路径与跨函数污点尚不可查；rxrpc 等大语料的全量入口普查留待后续验证卡 |
| 增量索引 | 每次 `index` 全量重建整库（DROP/CREATE + 事务重写） | 大项目重复索引成本高；尚无文件级增量更新 |
| 字段敏感 SVF | `points_to` 记录变量/调用点的目标集合，`field_path` 只是文本线索 | 不做字段敏感别名分析，跨字段/结构体路径精度有限 |
| 运行时注册入口 | 入口规则只看静态初始化器（操作表）；运行期赋值（如 `register_callback`）识别不到 | 属规则设计边界，需配置 `luoshu.entries.json` 补充 |
| AST 回退的宏节点 | 宏常量节点仅 native 路径产出 | 无 libclang 抽取器时宏符号缺失 |
| AST 回退的模板实参 | `templateArgs` 仅 native 路径填充；AST 回退按 mangled name 建实例化符号、该列为空 | 无抽取器时模板实参不可查 |
| `<external>` 占位边 | 仅表示外部调用者，不展开实现 | 只用于入口展示与可达性起点 |

