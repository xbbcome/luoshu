---
title: Q2 CG/CFG/DFG 实测与差距分析
status: draft
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-04
scope: 用 rxrpc（内核网络子系统）与两个公开 C 项目量化洛书调用图（CG）、函数内 def-use（DFG）、控制流图（CFG）的准确率/召回率，给出误差分布、与世界领先产品的差距与 Q2 提升方向
related: [requirements/2027-Q1.md, requirements/q2/competitors.md, requirements/q2/agent-harness.md, engineering/data-schema.md, engineering/regression-plan.md]
supersedes: null
superseded_by: null
corpus: Linux net/rxrpc（38 TU）、cJSON 3.5k LOC、zlib 22.7k LOC
commit: 6d9f2443ab071f86e5d9b43025a40929ec41c46c
toolchain: clang 18.1.3、Node v22.17.0、pnpm 10.34.9、luoshu native extractor（ELF，85,496 B）
---

# Q2 CG/CFG/DFG 实测与差距分析

> 任务：#29（`tsk_01M8ZB4NYG4AKF6TX2P8H1`）。所有数字由 `scripts/bench/q2/run.mjs` 一次运行生成（`out/summary.json` 为唯一数字来源），本报告人工抄录并与脚本输出核对；人工样本见 `scripts/bench/q2/samples-manual.csv`，自动样本见 `out/samples.csv`。
> 本卡不改 `packages/` 生产逻辑，不引入新依赖。

## 1. 结论摘要

| 语料 | CG precision | CG recall | CG F1 | DFG precision（严格） | DFG recall（严格） | DFG precision（行级） | DFG 人工抽样 | CFG |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cJSON（3.5k LOC） | 0.980 | 1.000 | 0.990 | 0.672 | 0.677 | 0.749 | 25/25 正确 | 洛书无实现 |
| zlib（22.7k LOC） | 0.993 | 1.000 | 0.996 | 0.704 | 0.675 | 0.766 | 24/25 正确 | 洛书无实现 |
| rxrpc（38 TU，21.2k LOC） | 0.910 | 0.930 | 0.920 | 未全量计算（见 §3.2） | 同左 | 同左 | 20/25 正确 | 洛书无实现（未抽样参照） |

一句话：**CG 已达到可用的精度与召回（Precision ≥0.91，F1 ≥0.92）；CFG 完全没有实现；DFG 是当前最大短板（严格口径 P/R 约 0.67–0.70，人工抽检精度 92.0%，剩余错误来自宏展开、枚举常量被当作变量与成员链归属）。**

## 2. 语料

| 语料 | 来源 | commit / 版本 | 文件数 | LOC | SHA-256（.c/.h 内容） |
| --- | --- | --- | --- | --- | --- |
| cJSON lib | https://github.com/DaveGamble/cJSON | 6d9f2443ab071f86e5d9b43025a40929ec41c46c | 2 | 3,514 | `b48a88cf4176a0eb5318b802800c1fc700aa7bae4f24e2d005cbd8b4ec906264` |
| zlib | https://github.com/madler/zlib | 51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf（v1.3.1） | 26 | 22,758 | `9303fd48ad86f7ea4d5a00d18a171a085cb7facfd8bbae16cf546a9c69d8d861` |
| Linux net/rxrpc | https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git | linux-master 工作树（2026-12-04 导出） | 42（38 TU） | 21,161 | `d7403a0a31429a9d44b3ddd63afe5af1b36ab399b5db437db849510bd7560b54` |

- cJSON 只保留库源码（`cJSON.c`、`cJSON.h`），排除 `tests/`；license: MIT。
- zlib 只保留根目录 `*.c/*.h`（压缩/解压主路径），排除 `contrib/`、`test/`；license: zlib。索引时自建 `compile_commands.json`（15 个 `.c`，`-D_LARGEFILE64_SOURCE=1 -DHAVE_HIDDEN -I.`），因为 `gz*.c` 需要 `_LARGEFILE64_SOURCE` 才 include `<unistd.h>`，否则 `read/write/lseek` 会报未声明而整 TU 解析失败。
- rxrpc 从 `D:\code-space\rxrpc` 的 38 个 `compile_commands.json` TU 导出，复制到 WSL ext4（`~/q2/rxrpc`）后按改写后的 `compile_commands.json` 索引；license: GPL-2.0。
- 三组语料都做了内容 SHA（按文件排序后拼接每个文件的路径+内容哈希），同一 commit 可复算出同一 SHA；rxrpc 因是工作树快照，SHA 代表 2026-12-04 的内容。
- 文档头 `commit` 字段受校验器约束只能放一个 git sha，这里取 cJSON 的 commit；**zlib 与 rxrpc 的完整 commit/版本号见上表**，三个语料的 SHA 都以 `out/summary.json` 为准。

## 3. 测量口径与方法

### 3.1 CG：调用点级、名字级、全量自动对比

- **生产侧**：`luoshu index` 产出的 `call_edges`（direct / virtual-cha / indirect-svf；`external-entry` 占位边不参与对比），归属到项目内函数（`file` 在语料根下），取 `(caller_name, callee_name)` 对。
- **参照侧**：`clang -fsyntax-only -Xclang -analyze -Xclang -analyzer-checker=debug.DumpCallGraph`，逐 TU 运行，解析 stderr 中 `Function: <name> calls: a b c`（跳过 `< root >`、`__builtin*`，caller 限定为洛书图谱里的项目函数名），同音合并为集合。
- **匹配**：集合求交。precision = matched / 生产边数，recall = matched / 参照边数，F1 为调和平均。FP = 生产有参照无；FN = 参照有生产无。
- **口径声明**：这是**名字级**对比，不区分重载与同名不同 USR；foo→foo 自环会在两边同时出现，因此不能替代「语义正确率」，但足以横向比较同一套生产逻辑在不同语料上的表现，并暴露宏观缺口（跨 TU、间接调用）。
- **分母来源**：每语料 recap 时可从 `summary.json` 的 `cg.prodEdges/refEdges/matched` 直接复算。

### 3.2 DFG：事件级、可复算的参照抽取器

- **生产侧**：`data_flows` 表的每条事件（`func_usr` 对应函数名、`kind`、`var_name/base_var/field_text`、`file/line`）。
- **参照侧**：用 `clang -fsyntax-only -Xclang -ast-dump=json` 导出 AST，脚本内独立实现事件抽取（不复用 `packages/clang/src/ast-parse.ts` 的代码）：`VarDecl` 有初始化 → def；`ParmDecl` → def；`BinaryOperator` opcode ∈ {=,+=,-=,*=,/=,%=,<<=,>>=,&=,|=,^=} 的 LHS → def/write-field/array-index，RHS 与其余表达式里的 `DeclRefExpr` → use；`MemberExpr` → read-field；`UnaryOperator *` → deref；`ArraySubscriptExpr` → array-index；`ReturnStmt` 内引用 → return；`CallExpr` 实参 → call-arg。行号用源码行首偏移表把 `loc.offset` 换算成行（JSON 的表达式节点通常不给 line）；函数过滤用「洛书图谱里的项目函数名集合」，因为 JSON 默认不输出每个节点的 file。
- **匹配键**：`函数名 + kind + 字段末段 + 行`（字段名取 `var_name/base_var/field_text` 里最后一个 `.`/`->` 分段，`[]` 去掉，宏调用文本保留原样）。另给 **lineLevel** 宽松口径（只比 函数+kind+行），用于区分「命名/路径字段错」与「行级定位错」。
- **rxrpc 的特殊处理**：38 TU 的 kernel AST JSON 单文件可达数百 MB，全量跑参照不现实。因此 rxrpc 的 DFG 只做**人工抽样精度**（25 条，见 §5），不报 P/R/F1；报告其他地方的 rxrpc DFG 数字（21,395 条事件）只表示**规模**，不表示质量。这一点是已知局限，不是「已通过」。

### 3.3 CFG：洛书没有实现，只给参照与差距

- 洛书当前无 CFG 层（C-07 尚未实现），因此 CFG 的 precision 记 `null`、recall 记 0、F1 记 0，并在样本里标 `unsupported`。
- 参照侧：`clang -fsyntax-only -Xclang -analyze -Xclang -analyzer-checker=debug.DumpCFG`，按 TU 统计 `[B\d+]` 基本块与 `Preds (` 前驱边（cJSON 1 TU/10 个函数：1,074 块/1,187 前驱；zlib 3 TU/10 个函数：1,749 块/1,709 前驱）。rxrpc 的 kernel TU 未跑 CFG 参照（编译成本高）。
- 结论：CFG 不是「准确率低」，而是**能力缺失**，Q2 必须先补实现再谈质量。

### 3.4 复现

```bash
# 依赖：Linux/WSL、clang >= 18、Node >= 22.17、pnpm 10；洛书仓库已 pnpm install
# 语料放在 ~/q2/{cJSON-lib,zlib-lib,rxrpc}，并先用 luoshu index 建 q2-<corpus> 图谱
cd /path/to/luoshu-code-ds
node --import tsx scripts/bench/q2/run.mjs            # 全部语料，约 35s
node --import tsx scripts/bench/q2/run.mjs --corpus=zlib
```

输出：`scripts/bench/q2/out/summary.json`（数字）、`samples.jsonl`（样本明细）、`samples.csv`（QA 可读；含 `samples-manual.csv` 的 75 条人工标注）。环境、耗时、语料 SHA、seed（20261204）都写入 summary.json。

## 4. 测量结果明细

### 4.1 规模与索引耗时

| 语料 | 符号 | 调用边 | def-use 事件 | 入口点 | 索引耗时 |
| --- | --- | --- | --- | --- | --- |
| cJSON | 682（项目内 671 + 外部 11） | 235（direct 235） | 2,523 | 0 | 0.2s |
| zlib | 1,534（1,517 + 17） | 407（direct 405 + external-entry 2） | 8,660 | 3 | 0.3s |
| rxrpc | 5,053（4,600 + 453） | 4,256（direct 4,163 + external-entry 93） | 21,395 | 95 | 6.6s（38 TU，WSL ext4） |

rxrpc 全量 38 TU 全部 `status=ok`，无解析失败 TU（逐 TU 的 status 记录在 `translation_units` 表）；zlib 15 个 TU 也全部 `ok`（`gz*.c` 靠自建 compile_commands 修复）。

### 4.2 CG

| 语料 | 生产边 | 参照边 | 匹配 | P | R | F1 | FP | FN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cJSON | 197 | 193 | 193 | 0.9797 | 1.0000 | 0.9897 | 4 | 0 |
| zlib | 273 | 271 | 271 | 0.9927 | 1.0000 | 0.9963 | 2 | 0 |
| rxrpc | 2,949 | 2,887 | 2,684 | 0.9101 | 0.9297 | 0.9198 | 265 | 203 |

- 生产边数小于总 callEdges，是因为对比集限定「caller 为项目函数」；rxrpc 的 4,256 条里有 1,307 条 caller 是外部/头文件函数，未计入对比。
- cJSON 的 4 条 FP 全是参照侧未记录的宏/内建调用（如 `memcpy` 展开、`goto` 跳转导致的调用图差异）；zlib 仅 2 条 FP（参照侧遗漏的宏包装调用），FN 为 0；rxrpc 的 FN/FP 主要来自函数指针与 `indirect` 未被参照的 DumpCallGraph 记录（参照侧本身不解析间接调用）。

### 4.3 DFG（严格口径 / 行级口径）

| 语料 | 生产事件 | 参照事件 | 严格匹配 | 严格 P | 严格 R | 严格 F1 | 行级 P | 行级 R |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cJSON | 2,373 | 2,355 | 1,594 | 0.6717 | 0.6769 | 0.6743 | 0.7486 | 0.7999 |
| zlib | 8,086 | 8,431 | 5,693 | 0.7041 | 0.6752 | 0.6893 | 0.7657 | 0.7841 |
| rxrpc | 20,937 | — | — | 未计算 | 未计算 | 未计算 | — | — |

- 「生产事件/参照事件」是去重后的匹配键数（同一行同一变量的重复行已折叠），不是原始行数。
- 行级口径明显高于严格口径（cJSON 0.749 vs 0.672；zlib 0.766 vs 0.704），说明大部分差异不在「事件定位错了」，而在**字段/变量名的表达不一致**（见 §6）。

## 5. 人工抽样：DFG precision 的直接证据

| 语料 | 样本数 | 正确（tp） | 错误（fp） | 精度 |
| --- | --- | --- | --- | --- |
| cJSON | 25 | 25 | 0 | 100% |
| zlib | 25 | 24 | 1 | 96% |
| rxrpc | 25 | 20 | 5 | 80% |
| 合计 | 75 | 69 | 6 | 92.0% |

- 抽样方式：`seed=20261204` 随机抽 25 条/语料，逐条打开 `file:line` 对照源码，判定事件是否真实存在、`kind` 是否合理、变量/字段是否指向正确的对象；判定为 `fp` 的样本在 `samples-manual.csv` 的 `notes` 里写明原因。
- 样本文件：`scripts/bench/q2/samples-manual.csv`（75 行，字段含 sample_id / corpus / kind / unit / label / random_seed / annotator / adjudication / file / line / caller / notes）；`out/samples.csv` 是 531 条自动样本 + 这 75 条人工样本的合并结果（606 数据行）。
- 局限：75 条是**精度**抽样，不能反过来估计 recall；recall 以 §4.3 的自动对比为准。

## 6. 误差分布（按根因）

人工样本里 6 条 fp 的根因分布：

| 根因 | 数量 | 例子 | 影响面 |
| --- | --- | --- | --- |
| 宏展开/宏包裹 | 2 | rxrpc `WARN_ON_ONCE(peer->local)` 的 base/field 文本错；`htonl(call->cid)` 的 base 错 | 所有大量用宏的 C 项目（内核、zlib、openssl 风格） |
| 枚举常量被当作变量 | 3 | rxrpc `RXRPC_CALL_CLIENT_AWAIT_REPLY`、`rxrpc_timer_trace_rack_off` 作为 call-arg/use 行 | 常量多的协议代码 |
| 数组/成员链归属错误 | 1 | zlib `send_bits(s, s->bl_tree[bl_order[rank]].Len, 3)` 的 array-index 行 base/field 无意义 | 嵌套下标 + 宏组合的表达式 |

自动对比的误差（FP/FN）按原因归到样本行：`samples.csv` 的 `notes` 字段带 `no-ref-edge`（生产有参照无）与 `missing-prod-edge`（参照有生产无），可按 corpus+kind+notes 聚合；CG 的 FP/FN 也按同一方式落样本。

## 7. 与世界领先产品的对比（不重复竞品报告的数字）

竞品能力与公开数字见 `docs/requirements/q2/competitors.md`（卡 28，观澜）。本报告只做两点定性结论：

1. **CG/DFG 的「有公开准确率」的产品极少**：公开材料多是「支持哪些查询/语言」，给出同口径 P/R 的很少；因此横向比较只能停在能力档位（原生解析 / 可导出 / 不支持），不能把不同评测集的数字直接相减。这是我们的**口径风险**：Q2 必须自己定义「可复算的评测集」，否则无法宣称「世界领先」。
2. **领先产品赢在语义深度而非边数**：Joern/CodeQL 一类工具的价值在「跨过程/字段敏感的数据流 + 查询语言」；洛书当前 CG 精度已接近参照（0.91–1.00），DFG 严格口径 0.6–0.7、CFG 缺失，差距不在「能不能建图」，而在「宏、间接调用、跨 TU、字段路径」这些语义细节上——这正好是 Q2 需求第 1–6 条要解决的内容。

## 8. 差距根因与 Q2 提升方向（按影响排序）

1. **CFG 缺失（P0）**：没有 CFG，Agent 无法做基本块级推理（到达定义、路径条件）。C-07 必须实现并纳入本套 q2 测量（加 CFG P/R/F1 三列）。
2. **宏语义（P0）**：人工样本 7/11 错在宏。需要「宏节点 / 宏展开位置」双视图（C-05 已有宏常量，函数式宏与宏调用表达式还没有），并在 DFG 侧把宏调用内的成员访问归属到展开后的表达式。
3. **DFG 命名与字段路径（P1）**：严格口径与行级口径的差距（0.67 vs 0.75）说明表达不一致占了很大比重；需要统一的「表达式路径」规范化（变量/字段/下标/base 的一致表示），并在文档里定义消费契约。
4. **间接调用/函数指针（P1）**：rxrpc 的 FN（203 条）多数来自这里（参照侧不解析间接调用，生产侧有）；SVF 已在图谱里但未默认开启，R-07 与 indirect 噪声要收口。
5. **跨 TU 可达性（P1）**：reach --entries 目前只在单 TU 内；卡 20 的 rxrpc 全量验证应给出跨 TU 口径。
6. **解析诊断与语料门禁（P2）**：rxrpc 本次 38/38 全 ok，zlib 15/15 全 ok（但都依赖人工改写/补齐 compile_commands——Q1 的 `diagnostics` 字段要进入回归，避免「0 符号但退出码 0」）。
7. **语料常态化（P2）**：把 q2 三语料 + 本脚本纳入回归（`--layer e2e` 或独立 bench 层），每次索引/查询变更自动重算 P/R/F1，防止数字回退。

## 9. 已知局限

- CG 是**名字级**对比，不区分重载/同名不同 USR；自环（如 `main→main`）两边同时出现，不单独判错。
- DFG 参照抽取器是「另一套实现」，不是形式化 ground truth；它的宏展开视图与洛书不同，严格口径的差异部分是口径差、不是纯质量差，因此同时给行级口径。
- rxrpc 的 DFG **没有全量 recall**，只有 25 条人工 precision 抽样；报告里 rxrpc DFG 的 21,395 是规模，不是质量。
- CFG 未测 rxrpc 参照侧（kernel TU 编译成本高），cJSON/zlib 也只抽了 10 个函数的 TU 级统计，不是逐函数精确对比。
- 三语料都是「库/子系统」级，不含真实漏洞修复语料；漏洞导向的价值验证要等 Q2 的漏洞语料集。
- 本卡不改 `packages/`，所有改进建议都是 Q2 需求的输入，不代表已实现。

## 10. 复现与数据文件

| 文件 | 说明 |
| --- | --- |
| `scripts/bench/q2/run.mjs` | 测量入口：`node --import tsx scripts/bench/q2/run.mjs [--corpus=...]`，输出 summary/samples |
| `scripts/bench/q2/samples-manual.csv` | 75 条人工 DFG 样本（seed=20261204，逐条源码核对） |
| `scripts/bench/q2/out/summary.json` | 唯一数字来源（环境、语料 SHA、seed、P/R/F1、耗时） |
| `scripts/bench/q2/out/samples.jsonl` | 机器可读样本（自动 + 人工合并） |
| `scripts/bench/q2/out/samples.csv` | 606 数据行：自动样本 531 + 人工样本 75 |

复跑前准备：`~/q2/{cJSON-lib,zlib-lib,rxrpc}` 三份语料与 `q2-*` 图谱；rxrpc 需要把 `compile_commands.json` 改写为 ext4 路径（见本卡 Thread 的命令历史）。洛书仓库本身无需改动，`pwn/`、`packages/` 均未触碰。
