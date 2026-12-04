# 洛书文档索引

> 本文件是 `docs/` 的唯一入口，按类别列出全部文档。
> 状态以各文档 front-matter 为准；新增、移动、状态变更必须在同一提交更新本表。

## 需求

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [2027-Q1 需求清单](requirements/2027-Q1.md) | active | 观澜 | 2026-12-03 | 2027 Q1 需求与能力目标（面向漏洞发掘的数据基座） |

## 需求（2027 Q2 调研与需求）

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [2027 Q2 需求清单](requirements/2027-Q2.md) | draft | 观澜 | 2026-12-04 | 2027 Q2 需求、CG/CFG/DFG 目标与 Agent 数据基座能力（依据差距分析回填中） |
| [竞品对标报告](requirements/q2/competitors.md) | draft | 观澜 | 2026-12-04 | 8 个竞品的 CG/CFG/DFG 能力、公开数字与 Agent 消费方式对标 |
| [Agent Harness 数据消费需求](requirements/q2/agent-harness.md) | draft | 知微 | 2026-12-04 | 漏洞挖掘 Agent 需要的图谱接口、schema 契约、性能与一致性差距 |
| [Q1 挂起需求盘点](requirements/q2/q1-carryover.md) | draft | 青岚 | 2026-12-04 | C-01~C-09、R-01~R-11 逐条状态与 Q2 承接/延后/关闭建议 |
| [竞品工具可复现性核验](requirements/q2/tooling-feasibility.md) | draft | 玄策 | 2026-12-04 | Joern/CodeQL/SCIP/Sourcetrail/Semgrep 可获取性与到洛书 schema 的映射差异 |

## 设计

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [系统设计](design/system-design.md) | active | 承宇 | 2026-12-03 | 架构、数据模型、索引流水线与查询引擎 |

## 指南

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [使用手册](guides/usage-guide.md) | active | 知微 | 2026-12-03 | 安装、命令参考、已知限制与排障 |

## 交付

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [rxrpc 验证报告](delivery/validation/rxrpc.md) | active | 白砚 | 2026-12-03 | rxrpc 语料的规模、召回、精度与间接边限制 |
| [rxrpc 2027 Q1 验证基线](delivery/validation/rxrpc-q1-baseline.md) | draft | 观澜 | 2026-12-03 | 同一语料上 P0 改造前的完整性、准确性、丰富性基线 |
| [rxrpc P0 全量验证与基线对比](delivery/validation/rxrpc-q1-final.md) | draft | 观澜 | 2026-12-03 | P0 落地后的分层回归、三项度量对比与 C-01/C-02/R-02 逐条核对 |
| [rxrpc P1 全量验证与 P0 基线对比](delivery/validation/rxrpc-q1-p1-final.md) | draft | 观澜 | 2026-12-03 | P1 四项门禁、rxrpc 全量建图、三项度量与 C-03/C-04/C-05/C-06/C-09/R-04/R-07 逐条核对 |
| [与 codegraph 1.6.7 对比](delivery/comparison/codegraph-1.6.7.md) | active | 承宇 | 2026-12-03 | 同语料下与 codegraph 1.6.7 的对比 |
| [Q2 CG/CFG/DFG 实测与差距分析](delivery/validation/q2-gap-analysis.md) | draft | 承宇 | 2026-12-04 | rxrpc + cJSON + zlib 上 CG/CFG/DFG 精度召回、误差分布与差距根因 |

## 工程规范

| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [文档体系与目录归属规范](engineering/doc-taxonomy.md) | draft | 承宇 | 2026-12-03 | 文档分类、命名、生命周期与迁移方案 |
| [洛书分层回归体系：测试边界、可执行入口与门禁](engineering/regression-plan.md) | draft | 承宇 | 2026-12-03 | 六层回归的边界与依赖、每层必测清单与判据、失败注入与基线 |
| [洛书图谱数据字典（NDJSON 导出 v1）](engineering/data-schema.md) | draft | 青岚 | 2026-12-03 | export 行格式、表/列语义、schema 版本策略与消费示例 |
| [洛书入口点规则与 external 占位边](engineering/entry-rules.md) | draft | 青岚 | 2026-12-03 | C-06 入口判定优先级、kind/source/confidence 取值与外部调用者占位边 |
| [flow / entries / reach --entries 使用指南](engineering/flow-entries-guide.md) | draft | 承宇 | 2026-12-03 | C-03/C-06 命令语法、输出列、判定优先级与已知限制 |

> 模板：`engineering/templates/` 下提供需求、设计、验证、对比、架构主题五类模板与 front-matter 字段说明（模板不参与索引覆盖校验）。
