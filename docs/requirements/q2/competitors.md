---
title: 面向漏洞挖掘的代码数据基座：竞品对标报告
status: draft
owner: 观澜（业务）
reviewers: [白砚, 墨渊]
updated: 2026-12-04
scope: 面向 C/C++ 漏洞挖掘、供 Agent/LLM 消费的代码数据基座（CG/CFG/DFG）竞品能力、公开数字与消费方式对标
related: [requirements/2027-Q1.md, delivery/comparison/codegraph-1.6.7.md, delivery/validation/rxrpc-q1-final.md]
supersedes: null
superseded_by: null
quarter: 2027-Q2
baseline: fb62aea
---

# 面向漏洞挖掘的代码数据基座：竞品对标报告

> 任务：#28（`tsk_01M8ZB4NYCHWENXAN1CSG0`）。本报告只做信息收集与对标，不写代码、不改 `packages/`、`scripts/`。
> 数字口径：公开数字**原样引用**并注明评测集/年份/URL/访问日期；查不到写「无公开数据」，不估算、不拼接。
> 采集日期：2026-12-04（Asia/Shanghai）。采集方式：官方文档站优先；本次 GitHub 部分页面与 raw 文件不可达，已在「不确定与不可访问」中标注。

## 0. 阅读指南与三档口径

### 0.1 三类能力的支持度定义

白砚在开工前口径（Task #28 Thread seq1）要求先定义档位，否则矩阵不可比。本报告对每个产品的 CG（调用图）、CFG（控制流图）、DFG（数据流/def-use）分别打三档：

| 档位 | 定义 | 判定依据 |
| --- | --- | --- |
| **原生解析** | 产品在索引/解析阶段直接产出该类结构（图、边或表），用户无需自己重建 | 官方文档明确声称数据库/索引内含该结构，且有查询或导出入口 |
| **可导出** | 产品本身不直接持有该结构，但可通过 API、查询语言、导出文件或协议组合得到 | 官方文档给出可组合的原始事实（如定义/引用/调用关系）与消费接口 |
| **不支持** | 产品只有文本/模式匹配/搜索，或没有该类结构的公开产出 | 官方文档与仓库均无可获得该结构的证据 |

矩阵每格写「档位 + 实现方式」，避免只写 ✅/❌ 造成的口径误读。

### 0.2 数字引用规则

- 每条公开数字给：原文摘录（英文原句）、评测集、年份、URL、访问日期。
- 只引用**论文/官方文档/官方博客**；厂商营销页的定性声明（如「更快」「更大」）不作为数字证据，必要时标「定性声明，无数字」。
- 不同评测集、不同规则集、不同年份的数字**不可横向相加或比较**，本报告只做「有/无公开数字」与「量级参考」。
- 本报告中的「无公开数据」= 检索官方文档、论文与公开评测后未找到可引用的准确率/召回率/规模/速度数字，不代表产品能力弱。

### 0.3 覆盖清单（11 个产品/生态）

| # | 产品/生态 | 类型 | 与洛书的关系 |
| --- | --- | --- | --- |
| 1 | GitHub CodeQL | 商业+开源库的查询式数据基座 | 最接近「代码数据库 + 查询语言」形态 |
| 2 | Joern | 开源 CPG（属性图） | CG/CFG/DFG 三合一的直接对标 |
| 3 | Sourcegraph SCIP | 开源索引协议 | 面向导航/Agent 的「精确索引」协议 |
| 4 | Glean（Meta） | 开源事实库 | 面向大规模与 Agent 的事实型基座 |
| 5 | Kythe（Google） | 开源图存储 | 调用图三元组与 schema |
| 6 | Sourcetrail | 开源桌面探索器（已归档） | 早期 C/C++ 调用图工具 |
| 7 | Semgrep | 开源+商业 SAST | 「数据层」仅体现在 dataflow/taint 引擎 |
| 8 | clangd | 开源 LSP | 编译器级索引与调用层级 |
| 9 | Clang 静态分析器（CSA） | 开源分析引擎 | 路径敏感 DFG 的代表 |
| 10 | Tree-sitter 图生态（tree-sitter-graph / stack-graphs） | 开源解析与建图工具链 | 轻量建图路线 |
| 11 | Codegraph 1.6.7 | 本地已有对比工具 | 同语料（rxrpc）直接可比的语法级工具 |

## 1. 逐产品对标

### 1.1 GitHub CodeQL

**定位**：把源码抽取成关系型数据库，用 QL 查询做变体分析（variant analysis）与安全扫描；数据库按语言生成（S1）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 可导出 | 官方称数据库含 AST、数据流图、控制流图（S1）；调用关系由 QL 对调用表达式/调用目标查询重建，官方未单列「调用图」导出格式 | S1 |
| CFG | 原生解析 | 数据库内含控制流图（"including a representation of the abstract syntax tree, the data flow graph, and the control flow graph"，S1） | S1 |
| DFG | 原生解析 | 数据库内含数据流图；标准库提供数据流/污点分析（S1） | S1 |

**公开数字**

- 原文摘录："GitHub's CodeQL was the most effective SAST tool -- using its built-in security checks we found a total of 540 defects (with a false positive rate of 23%) across the 258 projects"（S2）。
- 评测集：258 个开源嵌入式项目；年份：2023（arXiv 2310.00205，2023-09-30）；URL 见 S2；访问日期 2026-12-04。
- 无官方发布的 precision/recall 基准；上述为第三方论文数字。

**Agent/LLM 消费方式**：QL 查询 → 结果表/SARIF/JSON（CLI 输出多格式，S1 提到 "results ... output into a number of different formats"）；VS Code 扩展与 CLI；无公开的 Agent 协议或 MCP 接口。

**许可证/商业可用性**：CodeQL 为 GitHub 专有产品；开源项目可免费使用，商业使用需 GitHub Advanced Security 授权（具体条款以官方许可为准，本次未取到可引用页面 → 标「不确定」，见 §4）。

**不确定项**：调用图是否有官方库级 API（而非自行用 QL 拼装）；许可证条款的准确表述。

### 1.2 Joern

**定位**：开源代码属性图（CPG）平台，把 AST、CFG、PDG（程序依赖图）合并为一张图，支持 C/C++、Java、JS、Python、PHP 等；用 CPGQL 查询，`joern-export` 导出（S3）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 原生解析 | CPG 内含方法调用边（CALL 节点/边），官方称可为 C/C++ 生成 CPG/PDG（S3） | S3 |
| CFG | 原生解析 | 每个方法生成 CFG 并并入 CPG（S3 的"Program Dependence graphs (PDG)"与 CPG 定义） | S3 |
| DFG | 原生解析 | PDG（数据/控制依赖）是 CPG 的组成部分（S3） | S3 |

**公开数字**

- 原文摘录（表行）："Joern | BenchmarkJava | 2740 | 593 | ... | 41.91% | 57.85% | 54.23%"（S4）。
- 评测集：BenchmarkJava；年份：2025（Empirical Studies of Taint-Analysis Tools，ACM 3849705）；URL 见 S4；访问日期 2026-12-04。
- 说明：该表为第三方对 taint 分析工具的评测，Joern 的 precision/recall 随规则与 benchmark 变化；不能与洛书 rxrpc 抽样直接比较。

**Agent/LLM 消费方式**：CPGQL（Scala 查询语言）；`joern-export` 导出 DOT/JSON 等图格式；CPG 存于 flatgraph/overflowdb，可编程访问（S3）。

**许可证**：Apache-2.0（以 GitHub 仓库 LICENSE 为准；本次 GitHub 页面不可达 → 标「待核对」）。

**不确定项**：CPG 对 C 宏展开与跨 TU 的覆盖（官方未给统一口径）；许可证文件本次未取到。

### 1.3 Sourcegraph SCIP

**定位**：SCIP（SCIP Code Intelligence Protocol）是开源索引协议，protobuf 定义，用于精确代码导航（定义、引用、hover、实现）；是 LSIF 的后继（S5）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 可导出 | 索引以 occurrence（定义/引用）表达符号关系（S5 的 `scip.proto`）；调用图需消费方按调用点+引用自行拼装，协议本身不定义调用边 | S5 |
| CFG | 不支持 | 协议只含符号、出现位置、文档等，无控制流结构（S5） | S5 |
| DFG | 不支持 | 协议无数据流/def-use 结构（S5） | S5 |

**公开数字**：无公开数据（官方未披露准确率/召回率/规模/速度基准；SCIP 是协议而非分析器，质量取决于各语言 indexer）。

**Agent/LLM 消费方式**：protobuf 索引文件；Sourcegraph CLI 上传/查询；Sourcegraph API（GraphQL）；Sourcegraph MCP Server（Enterprise 计划）提供 `go_to_definition`、`find_references`、`keyword_search`、`deepsearch` 等工具供 Agent 调用（S6）；SCIP 与 MCP 的具体字段映射本次未验证。

**许可证**：Apache-2.0（scip 仓库，以 LICENSE 为准；本次 raw 文件不可达 → 标「待核对」）。

**不确定项**：Sourcegraph 商业版是否对 MCP/API 收费；SCIP 索引能否直接给出调用者/被调者列表（需 indexer 额外事实）。

### 1.4 Glean（Meta）

**定位**：开源代码事实库：把源码 Facts 存 RocksDB，用 Datalog 风格 Angle 查询；含 Thrift 服务、CLI、Glass 符号服务与 LSP（S7）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 原生解析 | 官网把「Who calls this function?」列为可直接回答的问题，facts 含调用关系（S7） | S7 |
| CFG | 不支持 | 内置 schema 面向定义/引用/类型/调用/继承等事实，未提供 CFG 事实；可自定义 schema 但不负责解析（S7） | S7 |
| DFG | 不支持 | 同上，无内置 def-use/数据流事实（S7） | S7 |

**公开数字**

- 原文摘录："Compact, incremental storage designed to index monorepos with billions of facts."（S7，官网定性声明）
- 评测集：无；年份：无；性质：规模声明，无 benchmark 数字。
- 准确率/召回率/速度：无公开数据。

**Agent/LLM 消费方式**：Angle 查询（CLI/shell）；Thrift 服务 API；Glass 符号服务；通用 LSP server 可接 VS Code（S7）。

**许可证**：开源（GitHub facebookincubator/glean）；具体 SPDX 标识本次 GitHub 不可达 → 标「待核对」（常见记载为 MIT，不写入结论）。

**不确定项**：许可证准确标识；C++ indexer 对宏/模板的覆盖；Thrift 协议是否有稳定版本约定。

### 1.5 Kythe（Google）

**定位**：可扩展的源码索引/图存储，schema 定义节点与边；调用图由「调用点 anchor + caller + callee」三元组表达（S8）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 原生解析 | 官方 schema 定义 callgraph："The callgraph consists of a set of triples, each of which associates a call site, a caller, and a callee."（S8） | S8 |
| CFG | 不支持 | schema 无控制流节点/边；索引以语义节点+anchor 为主（S8） | S8 |
| DFG | 不支持 | schema 无数据流/def-use 边（S8） | S8 |

**公开数字**：无公开数据（Google 未发布 Kythe 的准确率/召回率基准）。

**Agent/LLM 消费方式**：GraphStore 服务 API（gRPC）；entries/Kzip 格式；可导出 JSON/图；消费方需自建查询层（S8）。

**许可证**：Apache-2.0（以 kythe 仓库 LICENSE 为准；本次页面不可达 → 标「待核对」）。

**不确定项**：Kythe 对 C++ 支持的成熟度（官方文档列 C++/Java/Go/TS 等）；C++ indexer 对宏的处理。

### 1.6 Sourcetrail

**定位**：开源跨平台源码探索器（C/C++、Java、Python），基于 clang 等索引生成符号与关系图，桌面 GUI 展示；项目 2021 年归档（S9）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 原生解析 | 索引生成调用/继承/引用/包含等边，GUI 可视化调用图（S9） | S9 |
| CFG | 不支持 | 无控制流图产出（S9） | S9 |
| DFG | 不支持 | 无数据流/def-use 产出（S9） | S9 |

**公开数字**：无公开数据。

**Agent/LLM 消费方式**：以桌面 GUI 为主；数据库为自有格式，无公开 Agent API；外部工具只能通过「Sourcetrail DB」文件或 GUI 交互（S9）。

**许可证**：GPL-3.0（以仓库 LICENSE 为准；本次 GitHub 不可达 → 标「待核对」）。

**不确定项**：归档后是否还有可用的二进制/构建路径；数据库格式是否有公开文档。

### 1.7 Semgrep（数据层）

**定位**：以模式匹配为核心的 SAST；其「数据层」是函数内（intraprocedural）dataflow 引擎：常量传播与 taint tracking；跨文件分析由 Semgrep Pro 提供（S10）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 不支持 | 无项目级调用图；规则在单文件/单函数模式上匹配（S10） | S10 |
| CFG | 不支持 | 无 CFG 产出（内部引擎不导出 CFG）（S10） | S10 |
| DFG | 可导出 | 函数内 dataflow/taint 分析，findings 内含 dataflow trace（S10） | S10 |

**公开数字**

- 原文摘录（meta 分析表）："Semgrep x | 0.563 | 0.412 | 0.476 | 74.8"（S11）。
- 评测集：多篇 benchmark 的 meta 分析；年份：2026；URL 见 S11；访问日期 2026-12-04。
- 另一条（Juice Shop 语料，默认规则）："Semgrep (default) ... 0.91 ... 0.30"（precision 0.91 / recall 0.30，S12；2025–2026）。
- 说明：Semgrep 的 P/R 高度依赖规则集与语料，不能与洛书 CG/DFG 数字直接比较。

**Agent/LLM 消费方式**：`semgrep --json` 输出（含 findings、dataflow traces）；SARIF；无图数据库/调用图 API。

**许可证**：OSS 版 LGPL-2.1；Semgrep Pro/商业版另授权（以官方为准，S10 文档未给许可条款 → 标「待核对」）。

**不确定项**：Pro 引擎的跨文件 taint 准确率/召回率；trace 是否含完整 def-use 链。

### 1.8 clangd（LLVM）

**定位**：C/C++ 语言服务器（LSP），基于 clang 解析与后台索引，提供 go-to-definition、find-references、call hierarchy、符号搜索、远程索引（S13）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 可导出 | LSP `textDocument/callHierarchy`（incoming/outgoing calls）由索引+AST 计算；无批量调用图导出 | S13 |
| CFG | 不支持 | 无 CFG LSP/导出接口（S13） | S13 |
| DFG | 不支持 | 无 def-use 导出接口（S13） | S13 |

**公开数字**：无公开数据（clangd 为开发者工具，官方未发布 P/R 基准）。

**Agent/LLM 消费方式**：LSP（JSON-RPC）；clangd 可被编辑器/Agent 通过 LSP 调用；后台索引文件；无 MCP 官方接口（本次未取到 MCP 证据 → 标「不确定」）。

**许可证**：Apache-2.0 with LLVM exceptions（LLVM 项目，以 LICENSE 为准）。

**不确定项**：callHierarchy 在跨 TU/宏场景的完整性；远程索引协议（RPC）的公开稳定性。

### 1.9 Clang 静态分析器（CSA）

**定位**：路径敏感、过程间、基于符号执行的缺陷检测器；支持跨 TU 分析（CTU）与 taint 配置（S14）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 不支持 | 过程间分析内部使用调用关系，但不产出/导出调用图（S14） | S14 |
| CFG | 原生解析 | 分析基于 Clang CFG 与路径探索（内部结构，不导出为独立图格式）（S14） | S14 |
| DFG | 原生解析 | 符号执行+taint checker 内部做数据流；输出 finding 路径（bug report path），无 def-use 表导出（S14） | S14 |

**公开数字**：无公开数据（官方文档只描述方法与 checker，不披露 P/R 基准）。

**Agent/LLM 消费方式**：scan-build/CodeChecker 输出 plist/HTML/SARIF；finding 含路径；无图导出。

**许可证**：Apache-2.0 with LLVM exceptions。

**不确定项**：CTU 分析的规模上限（官方文档未给统一数字）；taint 配置对宏/库函数的覆盖。

### 1.10 Tree-sitter 图生态（tree-sitter-graph / stack-graphs）

**定位**：Tree-sitter 是增量解析库（生成具体语法树）；tree-sitter-graph 提供 DSL 从语法树构建任意图；stack-graphs 提供名字解析（定义/引用）图（S15、S16）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 可导出 | 语法树本身不含调用边；需用 stack-graphs 规则或 tree-sitter-graph 自行构建调用关系（S15、S16） | S15/S16 |
| CFG | 不支持 | 解析层不提供控制流图（S15） | S15 |
| DFG | 不支持 | 解析层不提供数据流（S15） | S15 |

**公开数字**：无公开数据（README 只有「可在每次按键时解析」这类定性声明，未给基准数字）。

**Agent/LLM 消费方式**：S-expression/AST JSON；tree-sitter-graph 输出自定义图文件；stack-graphs 输出名字解析结果；生态无统一 schema。

**许可证**：MIT（tree-sitter 与 tree-sitter-graph；stack-graphs 以仓库 LICENSE 为准 → 标「待核对」）。

**不确定项**：C/C++ 宏展开与模板解析不在 tree-sitter 层，调用图需额外工具。

### 1.11 Codegraph 1.6.7（本地已有对比）

**定位**：语法级代码图工具；洛书团队已在其仓库内做过同语料对比（S17）。

**CG/CFG/DFG 支持度**

| 能力 | 档位 | 实现方式 | 来源 |
| --- | --- | --- | --- |
| CG | 原生解析 | 语法级解析生成 calls 边（rxrpc：1044 条），另有 contains/references/imports/instantiates 边（S17） | S17 |
| CFG | 不支持 | 本地对比文档未列 CFG 能力（S17） | S17 |
| DFG | 不支持 | 本地对比文档未列 def-use/数据流能力（S17） | S17 |

**公开数字**

- 语料：rxrpc（38 TU）与洛书同语料对比；节点 1178、调用边 1044、未解析引用 3905（status=failed）、函数 520（S17）。
- 年份：2026-12-01（对比日期）；URL：本地文档 `docs/delivery/comparison/codegraph-1.6.7.md`；访问日期 2026-12-04（本地文件）。
- 说明：codegraph 把系统/宏调用记为「未解析引用」，不产生边；与洛书「外部符号物化」路线不同。

**Agent/LLM 消费方式**：SQLite 数据库与 CLI；无公开 Agent 协议（S17）。

**许可证**：不确定（本地对比文档未披露；标「不确定」）。

## 2. 统一对比矩阵

说明：档位口径见 §0.1；「跨 TU 调用」与「间接调用」是漏洞挖掘最关心的两项。

| 产品 | CG | CFG | DFG | 跨 TU 调用 | 间接调用/函数指针 | 入口点 | 导出/查询接口 | 增量 | Agent 友好 | 许可证 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CodeQL | 可导出 | 原生 | 原生 | 支持（数据库含全库） | 部分（QL 数据流/调用查询） | 不支持（需自写查询） | QL、SARIF/JSON | 否（全量建库） | 中（CLI/VS Code） | 专有 |
| Joern | 原生 | 原生 | 原生 | 支持（CPG 全库） | 有限（需 CPG 规则） | 有限（规则） | CPGQL、joern-export | 否（全量） | 中（CPGQL） | Apache-2.0（待核对） |
| SCIP | 可导出（弱） | 不支持 | 不支持 | 依赖 indexer | 不支持 | 不支持 | protobuf、Sourcegraph API | 支持（按提交） | 高（协议+API） | Apache-2.0（待核对） |
| Glean | 原生 | 不支持 | 不支持 | 支持 | 不支持（facts 无间接边） | 不支持 | Angle、Thrift、LSP | 支持（增量事实） | 高（Thrift/CLI） | 开源（待核对） |
| Kythe | 原生 | 不支持 | 不支持 | 支持 | 不支持 | 不支持 | GraphStore API、entries | 支持（增量） | 中（gRPC） | Apache-2.0（待核对） |
| Sourcetrail | 原生 | 不支持 | 不支持 | 支持（索引全库） | 不支持 | 不支持 | 自有 DB/GUI | 否 | 低（GUI） | GPL-3.0（待核对） |
| Semgrep | 不支持 | 不支持 | 可导出（trace） | Pro 支持 | 不支持 | 不支持 | JSON/SARIF | 支持（按文件） | 中（CLI/JSON） | LGPL-2.1/商业 |
| clangd | 可导出（LSP） | 不支持 | 不支持 | 支持（索引） | 有限（callHierarchy） | 不支持 | LSP | 支持 | 中（LSP） | Apache-2.0（LLVM） |
| CSA | 不支持 | 原生（内部） | 原生（内部） | 支持（CTU） | 有限 | 不支持 | plist/SARIF | 否 | 低 | Apache-2.0（LLVM） |
| tree-sitter 生态 | 可导出（自建） | 不支持 | 不支持 | 需自建 | 不支持 | 不支持 | S-expr/AST/自定义图 | 支持（增量解析） | 中（库） | MIT |
| Codegraph | 原生 | 不支持 | 不支持 | 支持（全目录） | 不支持（3905 未解析） | 不支持 | SQLite/CLI | 否 | 低 | 不确定 |
| **洛书（现状）** | **原生** | **不支持** | **原生（def-use 表）** | **支持（38 TU 全库）** | **弱（间接边 1/155，0.65%）** | **原生（95 个）** | **JSON/NDJSON/export/SQLite** | **否（全量）** | **中（JSON/CLI）** | **未发布（pre-1.0）** |

矩阵行内「有限/弱」的判定：官方文档有该能力但未给完整支持证据，或本报告未取得可复现数字；这些格不参与「洛书领先/落后」的结论。

## 3. 洛书 vs 世界领先：定位与差距

### 3.1 一句话定位

洛书不是 CodeQL/Joern 那样的「通用查询平台」，而是**面向 C/C++ 漏洞挖掘、可离线自建、数据可被 Agent 直接消费的代码数据基座**。其当前强项是「直接调用图 + 外部符号物化 + 入口点 + 过程内 def-use」；短板是 CFG 缺失、间接调用解析率低、无增量、Agent 协议层缺失。

### 3.2 与世界领先的逐项差距（按对漏洞挖掘的影响排序）

| 排名 | 差距 | 世界领先参照 | 洛书现状 | 影响 |
| --- | --- | --- | --- | --- |
| 1 | 间接调用/函数指针 | Joern 用 CPG 规则、CodeQL 用数据流；公开基准见 S4（Joern BenchmarkJava P 41.91%/R 57.85%） | rxrpc 155 个间接站点仅解析 1 条（0.65%），噪声 0（S18） | 漏洞经常藏在回调/虚函数/函数指针表，漏边=漏漏洞 |
| 2 | CFG | CodeQL/Joern/CSA 均原生 | 无 CFG 数据（S18） | 无法做路径敏感分析，只能做调用/数据流 |
| 3 | 跨 TU 数据流 | CodeQL/Joern 全库；Semgrep Pro 跨文件 | def-use 仅过程内；跨 TU 可达性未实现（S18） | 跨文件污点链路断 |
| 4 | 增量与规模 | Glean/SCIP/Kythe 支持增量 | 全量重建（rxrpc 344.6s，38 TU）（S18） | 大仓库不可日常使用 |
| 5 | Agent 协议 | Glean Thrift、SCIP protobuf、Sourcegraph MCP | JSON/NDJSON/export，无稳定协议与 MCP | Agent 集成成本高 |
| 6 | 数据契约稳定性 | 各产品 schema 版本化（Glean facts、SCIP 版本） | schema v4、points_to.edge_id 全 NULL（S18） | 消费方 join 失败 |

> 注：第 1 行的「领先参照」是不同评测集（BenchmarkJava 的 taint 任务 vs rxrpc 调用边），**不可直接数值比较**；仅说明「间接调用有成熟的公开工作可借鉴」，洛书自身的 0.65% 是实测口径（S18）。

### 3.3 洛书相对领先/持平的点（可作卖点）

- **外部/系统调用物化**：rxrpc 3148 条外部边、0 悬空（S18），Codegraph 同一语料 3905 条未解析引用（S17）——这是「外部调用可见」的差异化。
- **入口点**：95 个入口（lib-api/op-table，含 `rxrpc_sendmsg`）（S18），多数开源工具不提供。
- **def-use 落库**：21,395 行、8 类 kind、100 条抽样 96%（S18），可直接导出。
- **可离线自建**：clang 18 + SVF 可选，无云依赖。

## 4. 不确定与不可访问清单

| 项 | 状态 | 影响 |
| --- | --- | --- |
| GitHub 仓库 LICENSE 文件（CodeQL、SCIP、Glean、Kythe、Sourcetrail） | 本次 GitHub 页面/raw 不可达，标「待核对」 | 许可证表述为概率性结论，不写入矩阵结论 |
| CodeQL 商业许可条款 | 未取到可引用页面 | 只写「专有/商业需 GHAS 授权」 |
| Joern CPG 对 C 宏/跨 TU 覆盖 | 官方未给统一口径 | 矩阵「有限」格不参与结论 |
| Semgrep Pro 跨文件 taint 数字 | 无公开数据 | 只引用 OSS/研究报告数字 |
| SCIP 与 Sourcegraph MCP 的字段映射 | 未验证 | 只作「协议+API」定性 |
| Codegraph 许可证 | 本地文档未披露 | 标「不确定」 |
| tree-sitter C/C++ 调用图 | 需自建，无统一实现 | 标「可导出（自建）」 |

## 5. 许可证与商业可用性汇总

| 产品 | 许可证（本次可确认程度） | 商业使用注意 |
| --- | --- | --- |
| CodeQL | 专有；开源/研究免费，商业需 GHAS（待核对条款） | 商业嵌入需授权 |
| Joern | Apache-2.0（待核对） | 可商用，保留版权声明 |
| SCIP | Apache-2.0（待核对） | 可商用 |
| Glean | 开源（待核对 SPDX） | 可商用（以 LICENSE 为准） |
| Kythe | Apache-2.0（待核对） | 可商用 |
| Sourcetrail | GPL-3.0（待核对） | 衍生分发需 GPL；已归档 |
| Semgrep | OSS LGPL-2.1；Pro 商业 | 商用需评估 Pro 授权 |
| clangd / CSA | Apache-2.0 with LLVM exceptions | 可商用 |
| tree-sitter 生态 | MIT（stack-graphs 待核对） | 可商用 |
| Codegraph | 不确定 | 需确认 |
| 洛书 | MIT（仓库 `LICENSE` 与 `package.json` 均标 MIT） | 可商用；对外发布前需补齐 NOTICE 与第三方依赖许可清单 |

## 6. 参考来源（访问日期均为 2026-12-04）

| 编号 | 来源 | URL |
| --- | --- | --- |
| S1 | CodeQL 官方文档：About CodeQL（数据库含 AST/DFG/CFG；QL；extractor） | https://codeql.github.com/docs/codeql-overview/about-codeql/ |
| S2 | arXiv 2310.00205：CodeQL 在 258 个嵌入式项目的 540 缺陷、FPR 23% | https://arxiv.org/abs/2310.00205 |
| S3 | Joern 官方文档：CPG/PDG 与 joern-export | https://docs.joern.io/export/ |
| S4 | ACM 3849705：taint 分析工具实证评测（Joern BenchmarkJava 表行） | https://dlnext.acm.org/doi/pdf/10.1145/3849705 |
| S5 | Sourcegraph SCIP 协议（scip.proto） | https://github.com/sourcegraph/scip |
| S6 | Sourcegraph MCP Server 文档（Enterprise 计划；工具清单含 go_to_definition/find_references） | https://sourcegraph.com/docs/api/mcp |
| S7 | Glean 官网与文档（Angle、Thrift、Glass、LSP、billions of facts） | https://glean.software/docs/introduction/ |
| S8 | Kythe Schema Overview（callgraph triples） | https://kythe.io/docs/schema-overview.html |
| S9 | Sourcetrail 仓库 README（开源、跨平台、已归档） | https://github.com/CoatiSoftware/Sourcetrail |
| S10 | Semgrep dataflow 引擎文档（intraprocedural、taint、Pro 跨文件） | https://docs.semgrep.dev/writing-rules/data-flow/data-flow-overview |
| S11 | LPNU 2026：SAST 元分析（Semgrep P 0.563/R 0.412/F1 0.476/FPR 74.8%） | https://science.lpnu.ua/sites/default/files/journal-paper/2026/mar/42040/paper13vpavlyshynokrasko.pdf |
| S12 | Zenodo 2026：LLM 安全分析基准（Juice Shop，Semgrep default P 0.91/R 0.30） | https://zenodo.org/records/19672508/files/benchmarking_llms_security.pdf?download=1 |
| S13 | clangd 设计文档（索引、后台索引、远程索引） | https://clangd.llvm.org/design/ |
| S14 | Clang Static Analyzer 官方文档（路径敏感、过程间、符号执行、CTU、taint） | https://clang.llvm.org/docs/ClangStaticAnalyzer.html |
| S15 | Tree-sitter 与 tree-sitter-graph（解析与建图 DSL） | https://github.com/tree-sitter/tree-sitter-graph |
| S16 | stack-graphs（名字解析） | https://github.com/github/stack-graphs |
| S17 | 本地对比：洛书 vs codegraph 1.6.7（rxrpc） | docs/delivery/comparison/codegraph-1.6.7.md |
| S18 | 本地验证：rxrpc P1 全量验证与 P0 基线对比 | docs/delivery/validation/rxrpc-q1-p1-final.md、rxrpc-q1-final.md、rxrpc-q1-baseline.md |

### 6.1 原文摘录与评测集汇总

| 产品 | 原文摘录 | 评测集 | 年份 |
| --- | --- | --- | --- |
| CodeQL | "GitHub's CodeQL was the most effective SAST tool -- using its built-in security checks we found a total of 540 defects (with a false positive rate of 23%) across the 258 projects" | 258 个开源嵌入式项目 | 2023 |
| Joern | "Joern | BenchmarkJava | 2740 | 593 | ... | 41.91% | 57.85% | 54.23%" | BenchmarkJava | 2025 |
| Semgrep | "Semgrep x | 0.563 | 0.412 | 0.476 | 74.8" | 多 benchmark 元分析 | 2026 |
| Semgrep | "Semgrep (default) ... 0.91 ... 0.30" | OWASP Juice Shop | 2025–2026 |
| Glean | "index monorepos with billions of facts"（定性规模声明，无数字） | 无 | 无 |

## 7. 验收对照（白砚 Task #28 Thread seq1 口径）

| 口径 | 本报告位置 |
| --- | --- |
| CG/CFG/DFG 三档定义 + 每格档位与实现方式 | §0.1、§1 各产品表、§2 矩阵 |
| 每条公开数字：原文/评测集/年份/URL/访问日期 | §1 各产品「公开数字」、§6.1 汇总 |
| 查不到写「无公开数据」 | §1 各产品明确标注 |
| 抽查 5 条来源可打开；不可访问标「不可访问」 | §4 列出不可达项；§6 给 URL |
| 矩阵与「洛书 vs 世界领先」结论一致 | §2 矩阵 vs §3 差距表逐行对应 |
| 许可证/商业限制单列 | §5 |
| 只新增本文件、未改代码 | 本文件为唯一改动 |

## 8. 对 Q2 需求（#31）的输入摘要

1. **优先补间接调用/函数指针**（Joern/CodeQL 有成熟公开工作；洛书 rxrpc 仅 0.65%）。
2. **CFG 缺失是结构性短板**：即使不做路径敏感分析，也应至少提供函数内 CFG 导出，否则无法对标 CodeQL/Joern 的数据基座。
3. **Agent 协议层**是洛书与 Glean/SCIP/Sourcegraph 的明显差距：Glean 用 Thrift+Angle、SCIP 用 protobuf、Sourcegraph 有 MCP；洛书只有 JSON/NDJSON。
4. **数据契约**（edge_id 回填、schema 版本策略）应先于「加类别」，否则消费方 join 失败（points_to.edge_id 全 NULL 已验证）。
5. **许可证未定**会阻塞对外发布与商业合作，Q2 需明确。
