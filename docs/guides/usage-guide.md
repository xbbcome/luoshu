---
title: 洛书使用手册
status: active
owner: 知微（UX）
reviewers: [白砚]
updated: 2026-12-03
scope: 安装、命令参考、查询用法、已知限制与排障
related: [design/system-design.md, delivery/validation/rxrpc.md]
supersedes: null
superseded_by: null
cli: luoshu 0.1.0（index/symbols/callees/callers/chain/reach/stats/toolchain）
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
luoshu reach <project> <function> [--kinds ...] [--system] [--same-tu] [--max-depth N]
```

正向 BFS 求某函数可达的全部函数与边数。

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--max-depth N` | 最大深度 | 64 |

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

---

## 6. 边类型与符号类型

### 6.1 边类型（EdgeKind）

| 值 | 含义 | 置信度 |
| --- | --- | --- |
| `direct` | AST 直接调用 `CallExpr → FunctionDecl` | 确定性最高 |
| `virtual-cha` | 虚函数分派，CHA（Class Hierarchy Analysis）保守给出所有 override | 完整但可能过估 |
| `indirect-svf` | SVF Andersen 指针分析解析函数指针/间接调用 | 精确（受 Andersen field-sensitive 精度限制） |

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
| `meta` | 元信息（projectRoot/clangVersion/svfVersion/edgeStats/symbolStats） |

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
- **同一 TU 判定**：`--same-tu` / `crossTu:false` 以「调用方与被调方声明/定义在同一文件」近似同一翻译单元（抽取器不记录符号所属 TU）。

### 12.2 排障

| 现象 | 处理 |
| --- | --- |
| `未找到图谱 … 请先运行 luoshu index` | 先对该项目执行 `index` |
| `函数名有歧义，请用全限定名或 USR` | 用 `symbols` 找到全限定名，或直接传 USR |
| `[index] SVF 失败，跳过（仍保留 AST 结果）` | 检查 bitcode 生成日志（通常为编译参数缺失，如 include 路径），或仅用 AST 结果 |
| `[index] 提示: 未找到 libclang 抽取器` | 运行 `bash .dev/build-extract.sh` 编译抽取器 |
| 大型项目内存不足（ast-dump 回退时） | 确保有 `luoshu-extract`（优先使用），或提供 compile_commands.json |
| `toolchain [fail]` | 检查 clang/llvm 是否安装、版本是否 18.x，或用 `LUOSHU_CLANG` 指定 |

---

## 附：相关文档

- 设计文档：[docs/design/system-design.md](../design/system-design.md)
- 内核 rxrpc 验证报告：[docs/delivery/validation/rxrpc.md](../delivery/validation/rxrpc.md)
- 项目总览：[README.md](../../README.md)
