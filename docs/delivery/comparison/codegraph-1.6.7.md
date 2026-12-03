---
title: 与 codegraph 1.6.7 的同语料对比
status: active
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-03
scope: 洛书 0.1.0 与 codegraph 1.6.7（extraction 30）在 rxrpc 语料上的规模、调用边与口径对比
related: [requirements/2027-Q1.md, delivery/validation/rxrpc.md]
supersedes: null
superseded_by: null
tool: codegraph
version: 1.6.7
corpus: rxrpc（Linux 7.4.0-rc5 net/rxrpc）
commit: 47773f1
---

# 图谱比对报告：洛书（luoshu）vs codegraph

比对对象：`D:\code-space\rxrpc`（Linux 内核 `net/rxrpc` 子系统，38 个 C 翻译单元）。

| | 洛书 luoshu | codegraph |
|---|---|---|
| 数据库 | `/mnt/d/code-space/rxrpc/.luoshu/default.graph.db` | `/mnt/d/code-space/rxrpc/.codegraph/codegraph.db` |
| 版本 | 0.1.0（本次构建） | 1.6.7（extraction 30） |
| 解析底座 | clang 18（libclang C API，真实预处理 + 语义分析） | 语法级解析（推断：未展开 C 宏） |
| 索引范围 | `compile_commands.json` 的 38 个 TU | 全目录 42 个文件（含 tests/rxrpc_kunit.c） |
| 比对日期 | 2026-12-01 | |

## 1. 规模对比

| 指标 | luoshu | codegraph |
|---|---|---|
| 符号/节点总数 | 3305（项目内 2852 + 外部引用 453） | 1178 |
| 调用边总数 | 4163 | 1044 |
| 其他边 | 继承边 0 | contains 1136 / references 334 / imports 42 / instantiates 25 |
| 未解析引用 | 0（全部物化为外部符号） | 3905（status=failed） |
| 翻译单元/文件 | 38 | 42 |

> 两者节点口径不同：luoshu 把字段（678）、参数（1336）也建成符号；codegraph 不建字段/参数节点，但有 `constant`（112，#define 常量）、`import`（267）节点。

## 2. 符号（函数 + 变量 + 类型）对比

| 类别 | luoshu | codegraph | 说明 |
|---|---|---|---|
| 函数 | **519**（518 定义 + 1 声明） | **520** | 交集 516（99.2%）；差异见 §2.1 |
| struct | 89 | 58 | 差异主要是匿名 struct 的计数口径（见 §2.2） |
| union | 46 | 15 | 同上（fcrypt.c 大量匿名 union） |
| enum | 14 | 14 | 一致 |
| 枚举常量 | 94 | 94 | 一致 |
| typedef | 4 | 4 | 一致 |
| 全局变量 | 72 | 52 (+112 constant) | codegraph 把 `#define` 常量单独计价；luoshu 不建宏节点 |
| 字段 | 678 | 无节点（object_members 表为空） | luoshu 覆盖结构体/联合体成员 |
| 参数 | 1336 | 无节点 | luoshu 覆盖形参 |

### 2.1 函数集合差异

- **仅 luoshu 有（3 个）**
  - `rxrpc_net`（`ar-internal.h:1375`，static inline）——codegraph 因**函数名与 `struct rxrpc_net` 同名**，漏建函数节点，并把 `rxrpc_net()` 调用错误记为指向 struct 的 `instantiates` 边（25 条），因此调用图中看不到该边；
  - `rxrpc_kernel_data_consumed`（`ar-internal.h:1513`，仅声明）——codegraph 未录入纯声明函数；
  - `__check_debug`（`af_rxrpc.c:32`，由 `module_param_named()` 宏展开生成的静态函数）——codegraph 未展开宏；**该符号对 luoshu 属噪声**（建议后续加入 `__check_*` 过滤）。
- **仅 codegraph 有（2 个）**：`test_fcrypt_pcbc`、`test_des_pcbc`（`tests/rxrpc_kunit.c`）——luoshu 的 compile_commands 未包含该 TU（KUNIT 未启用），属索引范围差异。

### 2.2 struct/union 计数差异

luoshu 的 89 个 Struct / 46 个 Union 中包含大量**匿名结构体/联合体**（如 `struct (unnamed at .../ar-internal.h:232:3)`），codegraph 只记具名者（并用 `<anonymous>` 汇总）。这是节点口径差异，不是真实类型缺失。fcrypt.c 的 33 个匿名 union 是最典型例子。

## 3. 调用边对比

以「调用者@文件 → 被调者@文件」去重后比较：

| 指标 | luoshu | codegraph |
|---|---|---|
| 项目内互调（去重 pair） | 823 | 854 |
| 交集 | **796** | **796** |
| 仅 luoshu | 27 | — |
| 仅 codegraph | — | 58 |

差异归因（可完全解释）：

| 差异 | 数量 | 原因 |
|---|---|---|
| 仅 luoshu | 25 | `X → rxrpc_net`：codegraph 漏函数节点并误归为 struct 的 `instantiates` 边 |
| 仅 luoshu | 2 | `af_rxrpc_init/exit → rxrpc_sysctl_init/exit`：同一函数，luoshu 归位到定义文件 `sysctl.c`，codegraph 归位到声明文件 `ar-internal.h` |
| 仅 codegraph | 52 | **security ops 函数指针分发**：如 `rxrpc_init_security → none_init/rxkad_init/rxgk_init`、`rxrpc_send_data → none/rxkad/rxgk_alloc_txbuf`。codegraph 通过 `rxrpc_security_types[]` 初始化列表中的函数指针做保守解析，全部命中；luoshu 的 AST 层不解析函数指针，需 `--svf`，但 SVF 对 `const struct` 数组字段精度不足（此前 rxrpc 实测仅 1 条间接边） |
| 仅 codegraph | 4 | `tests/rxrpc_kunit.c` 的两个测试函数（luoshu 未索引该 TU） |
| 抵消 | 2 | 上述 sysctl 归属差异在两边各出现一次，语义上是同一条边 |

**结论**：项目内**直接调用**两者高度一致（798 条语义公共边，占 luoshu 项目内边的 97%，占 codegraph 的 93.4%）。差异集中在两条路线：
- luoshu 走「编译器语义 + 外部符号物化」：外部/系统调用不丢失（3148 条外部边、0 未解析）；
- codegraph 走「语法解析 + 结构体初始化列表候选」：能保守解析 security ops 这类函数指针分发，但外部调用只能记为 3905 条未解析引用（`_enter` 129、`htonl` 124、`_leave` 115、`ntohl` 92、`_debug` 90、`atomic_read` 83、`refcount_read` 40 等，宏/内核函数居多），不产生边。

## 4. 测试函数专项：`rxrpc_writable`

源码 `af_rxrpc.c:52`：

```c
static inline int rxrpc_writable(struct sock *sk)
{
	return refcount_read(&sk->sk_wmem_alloc) < (size_t) sk->sk_sndbuf;
}
```

| 查询 | luoshu | codegraph |
|---|---|---|
| 符号 | `Function rxrpc_writable af_rxrpc.c:52:19`，`static`、`linkage=internal`、`typeText=int (struct sock *)`、`endLine=55` | node `function:5333fc41…`，`af_rxrpc.c:52-55`，docstring 完整 |
| callers | `rxrpc_write_space@:64`、`rxrpc_poll@:793` | `rxrpc_write_space@:64`、`rxrpc_poll@:793`（**完全一致**） |
| callees | `refcount_read`（外部符号，`:54`；默认隐藏，`--system` 可见） | **无**（`refcount_read` 记入 `unresolved_refs`：`af_rxrpc.c:54` status=failed） |
| chain | 可链 `rxrpc_poll → rxrpc_writable` | 存在 calls 边（`rxrpc_poll@793 → rxrpc_writable`） |

**解读**：两边对「被谁调用」判断一致；对「调用了谁」，luoshu 把系统头内联函数 `refcount_read` 物化为外部符号（信息可查），codegraph 只在未解析表里留了记录（查询接口不返回）。

## 5. 能力矩阵

| 能力 | luoshu | codegraph |
|---|---|---|
| 函数/全局变量符号 | ✅ 编译器级（宏展开、静态内联、声明） | ✅ 语法级（函数/变量/常量/类型） |
| 结构体字段/形参 | ✅ 建节点 | ❌ 无节点 |
| 宏定义常量 | ❌ 不建节点 | ✅ `constant` 112 |
| 直接调用边 | ✅ 4163（含外部） | ✅ 1044（仅项目内可解析） |
| 外部/系统调用 | ✅ 物化为外部符号（453，可查询） | ⚠️ 仅记未解析引用（3905） |
| 函数指针分发（security ops） | ⚠️ 需 `--svf`，且精度不足 | ✅ 经初始化列表保守解析（52 条） |
| 虚调用 CHA | ✅（纯 C 语料无实例） | ❌ 未体现 |
| 跨 TU 调用链 | ✅ chain/reach | ✅ calls 边 |
| 未解析引用可见性 | ⚠️ 无（全部物化，悬挂边=0） | ✅ 3905 条显式记录（含 candidates） |
| 全文检索 | ❌ | ✅ FTS5（nodes_fts） |
| 继承/引用关系 | 继承边（C 无） | `references` 334、`instantiates` 25、`imports` 42 |

## 6. 结论

1. **函数覆盖**：两工具在真实内核 C 代码上几乎一致（519 vs 520，交集 516）；差异全部可解释（宏展开、同名 struct/函数、KUNIT 测试文件、纯声明函数）。
2. **调用链**：项目内直接调用高度一致（798 条语义公共边）。差异呈互补：
   - luoshu 强在**编译器语义完整性与外部调用可见性**（无未解析、边不悬空）；
   - codegraph 强在**函数指针分发的保守解析**（security ops 全命中）与**未解析引用的显式记录**。
3. **测试函数 `rxrpc_writable`**：callers 两边完全一致；callees 上 luoshu 可查到 `refcount_read`（外部符号），codegraph 查不到（仅有未解析记录）。
4. **各自短板**（建议后续）：
   - luoshu：函数指针分发（可引入基于初始化列表的候选解析，或提升 SVF 对 const 数组的精度）；`__check_*` 等宏生成函数噪声过滤；宏常量节点缺失。
   - codegraph：同名 struct/函数冲突导致调用边误归；宏未展开导致 `_enter/_leave` 类调用无法解析；纯声明函数缺失。

## 附：复现方式

比对脚本在仓库 `.dev/` 下（只读打开两个 SQLite）：

```bash
node .dev/compare-codegraph2.mjs   # 函数集合、调用边、抽样 callees
node .dev/compare-codegraph3.mjs   # 符号分类差异、pair 全量差异、未解析高频名
node .dev/compare-codegraph5.mjs   # ar-internal.h 覆盖、rxrpc_net 边类型
node .dev/compare-codegraph6.mjs   # ar-internal.h 函数集合差异、instantiates 误归
```
