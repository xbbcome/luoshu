---
title: 洛书系统设计
status: active
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-03
scope: 系统目标、技术选型、总体架构、数据模型、索引流水线、查询引擎与验证策略
related: [requirements/2027-Q1.md, guides/usage-guide.md]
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
| 符号**找的全** | 每个翻译单元（TU）内的函数、变量、类、方法、枚举、typedef、宏展开后符号、模板实例化、隐式声明，一个不漏 | Clang **完整 AST**（`-ast-dump=json`） |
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
- Node 负责：compile_commands 解析、并发调度多 TU、AST JSON 解析、图合并去重、持久化、调用链查询；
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
                     │ ② clang 前端                                  │
 ┌─────────────┐     │   -ast-dump=json → 符号表 + 直接/虚调用边      │
 │  .c/.cpp/.h │────▶│   -emit-llvm     → bitcode                   │
 └─────────────┘     │                                               │
                     │ ③ SVF 后端                                    │
                     │   全程序 Andersen → 间接调用边(函数指针解析)   │
                     │                                               │
                     │ ④ 图合并/去重 (USR 为键)                      │
                     │ ⑤ 图存储 (SQLite，node:sqlite 零依赖) + ⑥ 查询引擎 │
                     └───────────────┬───────────────────────────────┘
                                     ▼
                     CLI: index / chain / callers / callees / server
```

**数据流**：`源码 → (compile_commands) → clang(AST+IR) → SVF(指针分析) → 统一调用图 → 存储 → 查询`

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
  isExternal?: boolean;     // 项目外符号（系统/内核/第三方库被调函数），仅为消除悬空边而合成
  type?: TypeRef;
  // 变量专有
  isConst?: boolean; storageClass?: string;
  // 函数专有
  signature?: string; isVirtual?: boolean; isPureVirtual?: boolean;
  parentUsr?: string;       // 所属类/命名空间
  templateArgs?: string[];
}
```

### 4.2 调用边（CallEdge）
每条边标注**解析来源与置信度**，让调用链查询结果可解释：

```ts
type EdgeKind = 'direct' | 'virtual-cha' | 'indirect-svf';

interface CallEdge {
  callerUsr: string;        // 调用方函数
  calleeUsr: string;        // 被调用函数
  kind: EdgeKind;           // direct=AST确定 / virtual-cha=CHA保守 / indirect-svf=指针分析
  callSite: { file: string; line: number; col: number };
  // 间接调用的证据（可选）
  indirectVia?: { var: string; value?: string; pointsToSet?: string[] };
}
```

### 4.3 类层次（ClassHierarchy）
用于 CHA 虚函数解析：`class → baseClasses[]`、`class → vtableFunctions[]`、`method → overrides[]`。

---

## 5. 处理流水线（Index Pipeline）

| 阶段 | 输入 | 工具 | 输出 |
|---|---|---|---|
| ① 编译数据库 | CMake/Bear | Node | 每文件精确 flags |
| ② 语法/符号 | 每 TU | `luoshu-extract`（libclang C API，只取项目内符号；缺失时回退 `clang -ast-dump=json`） | 全量符号、直接调用、类层次、vtable |
| ③ IR 生成 | 每 TU | `clang -emit-llvm -c` | `.bc` |
| ④ 链接 | 全部 `.bc` | `llvm-link` | 全程序 bitcode |
| ⑤ 指针分析 | 全程序 bc | SVF `wpa`（Andersen） | 函数指针→目标、间接调用边 |
| ⑥ 图合并 | ② + ⑤ | Node | 统一调用图（USR 去重） |
| ⑦ 持久化 | 图 | SQLite（node:sqlite，零原生依赖） | 可查询图谱 |

**关键设计——"找的全"的前提是喂对参数**：clang 必须以 `compile_commands.json` 中的精确 flags（`-I`、`-D`、`-std=`）解析每个文件，否则符号缺失/解析失败。工具在缺失编译数据库时提供启发式 fallback（扫描 `-I` 目录、通用系统头），并显式报告每个文件的解析状态。

**头文件 / `.inl` 处理**：`.inl` 常是内联/模板实现文件，被 `.h` 或 `.c/.cpp` 通过 `#include` 引入时随该 TU 自动解析（符号 `file` 指向 `.inl` 本身）。若项目**没有任何 `.c/.cpp` 翻译单元**（纯头文件库），或 `.inl` 未被任何 TU 包含，则以「头文件模式」把 `.h/.hpp/.hh/.hxx/.inl` 本身作为 TU（`-x c++-header` / `-x c-header`，语言按项目推断并在失败时自动切换）；已有编译单元的项目可用 `--headers` 显式追加。

---

## 6. 两大诉求的实现机制

### 6.1 符号全量发现（Clang AST）
- 遍历 AST 中所有 `Decl` 节点：`FunctionDecl`、`VarDecl`、`CXXRecordDecl`、`EnumDecl`、`TypedefDecl`、`NamespaceDecl`、`FieldDecl` 等；
- **宏展开**：clang 在预处理后生成 AST，`MacroDefinition`/展开位置均可捕获；
- **模板实例化**：`ClassTemplateSpecializationDecl` / 实例化的 `FunctionDecl` 一并采集（含隐式实例化）；
- **隐式声明**：编译器生成的构造函数/析构函数/运算符也记录，标注 `implicit`；
- 用 `USR` 去重，保证声明与定义、跨 TU 的同一符号只出现一次（定义优先）。

### 6.2 调用链准确性与完整性
三级解析，逐级提升覆盖，边类型标注来源：

1. **直接调用（direct）**：AST `CallExpr → 被调用 FunctionDecl`，确定性最高，覆盖普通函数调用。
2. **虚函数分派（virtual-cha）**：AST 捕获 `CXXMemberCallExpr`（虚）+ 类层次分析 CHA，把虚调用解析到所有可能的 override 目标（保守但完整）。可选：用 SVF 的 Vtable 分析进一步精确。
3. **间接调用（indirect-svf）**：SVF Andersen 指针分析解析函数指针/回调/成员函数指针，把 `(*fp)()` / `obj->method()` 解析到具体目标，避免断链。

**准确性保障**：每条边带 `kind`，查询可过滤/降权低置信度边；符号键用 USR + mangled name 与 SVF 的 `llvm::Function` 名对齐。

---

## 7. 调用链查询引擎

在统一调用图上支持：

- **callees(f)**：f 直接调用了谁（按边类型分组）；
- **callers(f)**：谁调用了 f（反向）；
- **chain(f → g)**：从 f 到 g 的全部调用路径（BFS/DFS，标注每步边类型），支持：
  - 仅 direct 边（高置信）／含 virtual／含 indirect 的完整图；
  - 路径长度上限、是否跨 TU、是否穿透系统库；
- **reachable(f)**：f 的完整可达子图。

查询选项：`edgeKinds`（边类型）、`includeSystem`（是否含外部/系统符号）、`crossTu`（是否跨 TU，false 时只看同一文件内调用）、`maxDepth`、`limit`；`hiddenExternalCallees/Callers` 给出被默认隐藏的外部符号数量。

> **外部符号（isExternal）**：项目代码调用的系统头/内核/第三方库函数（如 `refcount_read`、`printf`）会以轻量符号入图（仅声明位置与类型），保证调用边不悬空、`callees` 结果完整；查询默认隐藏，`--system` 显示。它们只表示「调用了它」，不展开实现。

输出为带边类型与调用点（file:line）的路径列表，便于人工核对与 IDE 跳转。

---

## 8. 仓库结构（pnpm monorepo）

```
luoshu-code-ds/
├── packages/
│   ├── core/      # 类型 + 图模型 + 调用链查询引擎（纯 TS，平台无关）
│   ├── clang/     # clang 驱动：compile_commands 解析、AST JSON 解析、bitcode 生成
│   ├── svf/       # SVF 桥接：C++ shim 构建脚本 + 输出解析 + 间接边
│   ├── store/     # 持久化（SQLite，node:sqlite 零原生依赖）
│   └── cli/       # CLI：index / symbols / callees / callers / chain / reach / stats / toolchain
├── .dev/          # 环境构建脚本（LLVM、Node、SVF）
├── examples/      # C/C++ 测试语料（覆盖直接/间接/虚/宏/模板/跨TU）
└── docs/          # 文档（迁移后结构）
    ├── requirements/   # 季度需求清单（2027-Q1.md）
    ├── design/         # 系统设计（system-design.md，本文件迁移后位置）
    ├── guides/         # 使用手册（guides/usage-guide.md）
    ├── delivery/       # 验证、对比与发布交付证据
    ├── architecture/   # 单题架构决策（预留）
    └── engineering/    # 文档流程与模板（doc-taxonomy.md）
```

---

## 9. 验证策略（对两大诉求逐条验收）

构造 `examples/` 语料，覆盖：直接调用、函数指针、回调注册、虚函数多态、纯虚、继承链、宏、模板实例化、跨 TU、static 内部函数、重载、extern、`std::function`。

**验收断言**：
1. **找的全**：符号表集合 == 手工预期的完整集合（含宏展开符号、模板实例、隐式函数）；
2. **调用链准**：每条预期调用链路都能查到，且边类型正确（函数指针路径标注 `indirect-svf`）；
3. **调用链全**：间接调用（回调）链路不中断，能完整串起 `register → callback → handler`。

---

## 10. 实施路线

1. 环境：WSL Ubuntu + LLVM/Clang 18 + Node 22 + SVF（.dev 脚本一键）；
2. `core`：类型 + 图模型 + 查询引擎（纯 TS，先有测试）；
3. `clang`：compile_commands 解析 + AST JSON 解析（符号 + 直接/虚调用边）；
4. `store`：SQLite 持久化；
5. `cli`：index + 查询命令，**端到端跑通"符号全量 + 直接/虚调用链"**（无需 SVF 即可验收诉求1）；
6. `svf`：C++ 桥接 + 构建脚本 + 输出解析，补齐间接调用，**完成诉求2全链路**；
7. 语料验收 + 文档 + 交付。

> 里程碑：第 5 步完成后，工具已能用 AST 满足"符号全量 + 直接/虚调用链路"；第 6 步叠加 SVF 后，补齐"函数指针/间接调用"这一完整性的最后拼图。
