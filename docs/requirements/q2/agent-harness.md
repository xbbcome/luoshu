---
title: Agent Harness 数据消费需求：数据基座接口与 schema 契约
status: draft
owner: 知微（UX）
reviewers: [白砚]
updated: 2026-12-04
scope: 漏洞挖掘 Agent（Harness/LLM）消费洛书图谱数据的场景、需求、数据契约、性能与一致性要求、现状差距
related: [requirements/2027-Q1.md, engineering/data-schema.md, engineering/regression-plan.md]
supersedes: null
superseded_by: null
quarter: 2027-Q2
baseline: fb62aea
---

# Agent Harness 数据消费需求：数据基座接口与 schema 契约

> 本文回答一个问题：**漏洞挖掘 Agent（命令行 Harness 或 LLM 工具链）要可靠地消费洛书数据，缺什么、按什么契约给、如何验收。**
> 只写需求与契约，不写实现；现状数字全部来自 HEAD `fb62aea` 的实测（命令与输出见 §9、§10），未实测的一律标注「未验证」。

## 1. 背景与目标

- 洛书 Q1 已从「符号 + 调用图」推进到「符号 + 调用图 + 绑定 + def-use + points-to + 入口点 + 未解析清单 + 批量导出」的数据基座（2027-Q1 需求清单，`docs/requirements/2027-Q1.md`）。
- Q2 的目标（Human 2026-12-04 更新）：**为漏洞挖掘而生的、服务 Agent Harness 的数据基座，CG/CFG/DFG 的准确率与召回率达到世界领先。**
- 判断标准不是「人能看懂」，而是「Agent 能缓存、能校验、能增量更新、能回答『这条数据多可信、多新、从哪来』」。本文的需求都按这个标准写。

## 2. 典型消费路径（场景定义）

漏洞挖掘 Agent 的一轮典型循环（每一步对应后文需求）：

1. **定入口**：从 `entries` 找 syscall / ioctl / netlink / lib-api / exported-symbol 入口（AH-08）。
2. **正向扩展**：沿 `refs`（调用边）做 callees/callers/chain/reach 遍历，只对高置信边展开（AH-07）。
3. **数据流追踪**：在受污染变量上用 `def_use` + `points_to` + `bindings` 做 def-use / 指针 / 实参绑定追踪（AH-07、AH-09）。
4. **缺口标注**：遍历到 `unresolved` 调用点或低置信边时，Agent 要能判断「这里数据缺失，换路或求助人」（AH-07）。
5. **落结论**：把候选（符号 USR、调用边、污点路径）写进自己的缓存/报告，跨轮次按稳定 ID join（AH-01）。
6. **增量刷新**：源码改动后只重建受影响部分，并按新鲜度信号决定是否复用缓存（AH-02、AH-06）。

## 3. 现状测量（HEAD fb62aea，2026-12-04）

### 3.1 测量环境与方法

- 环境：Windows 11 + WSL Ubuntu 24.04（Ubuntu 内 Node v22.17.0、pnpm 10.34.9、clang-18）。
- 小语料：`examples/demo`（7 个 TU；107 符号、29 调用边、130 条 def-use、3 个入口），复制到 `/tmp/agent-demo` 后索引。
- 大语料：`/mnt/d/code-space/rxrpc`（38 个 TU / 39 个 `.c`；`compile_commands.json` 38 条；图谱 12,042,240 字节，2026-12-03 索引）。
- 结论口径：本文所有「现状」均为本次实测；仓库既有报告中的数字（如 461.6s）另行标注来源。

### 3.2 现有出口清单

| 出口 | 形态 | 机器可读 | 来源 |
| --- | --- | --- | --- |
| `stats` | CLI | `--json`（schema_version "1"） | 复用 Q1 |
| `symbols` | CLI | `--json` / `--ndjson`，`meta{total,shown,limit,hidden_external,kind,name,system}` | 复用 Q1 |
| `callees` / `callers` | CLI | `--json` / `--ndjson`，含 `edges` 与 `by_kind` | 复用 Q1 |
| `chain` | CLI | `--json` / `--ndjson`，`data` 为路径数组 | 复用 Q1 |
| `reach` | CLI | `--json` / `--ndjson` | 复用 Q1 |
| `flow` | CLI | `--json` / `--ndjson`（def-use 按函数） | 复用 Q1 |
| `entries` | CLI | `--json` / `--ndjson` | 复用 Q1 |
| `status` | CLI | `--json`（含 schema_version、各表计数、quality） | 复用 Q1 |
| `export` | CLI | 仅 `--format ndjson`（9 张逻辑表） | 复用 Q1 |
| 人类可读输出 | CLI | 否（文本） | 复用 Q1 |
| 库级 API / MCP / LSP | — | **无**（`packages/` 下无 server/listen/MCP 代码） | 缺口 |
| 图格式导出（DOT/GraphML） | — | **无**（`--format dot` 报错，见 3.7） | 缺口 |

### 3.3 实测样本（JSON 包络与关键字段）

demo 实测（`/tmp/agent-demo`）：

```bash
luoshu stats  /tmp/agent-demo --json
{"schema_version":"1","command":"stats","ok":true,"project":"/tmp/agent-demo","data":{
 "symbols":{"total":107,"project":106,"external":1},
 "function_symbols":29,
 "call_edges":{"total":29,"by_kind":{"direct":23,"virtual-cha":4,"indirect-svf":1,"external-entry":1}},
 "inherit_edges":2,"translation_units":7,
 "generated_at":"2026-12-04T01:37:36.380Z","clang_version":"Ubuntu clang version 18.1.3 (1ubuntu1)",
 "svf_version":null,...}}
```

```bash
luoshu status /tmp/agent-demo --json
{"schema_version":"1","command":"status","ok":true,"project":"/tmp/agent-demo","data":{
 "schema_version":4,"expected_schema_version":4,"stale_schema":false,
 "unresolved":{"total":2,"by_reason":{"ptr-field":1,"ambiguous-name":1}},
 "param_bindings":26,"points_to":{"total":30,"unresolved":24},
 "translation_units":{"total":7,"by_status":{"ok":7},"parse_failures":0,"missing_note":0},
 "resolve_rate":{"resolved":1,"unresolved":2,"rate":0.333},
 "tables":{"symbols":107,"call_edges":29,"inherit_edges":2,"translation_units":7,
           "unresolved_calls":2,"param_bindings":26,"points_to":30},
 "quality":{"ok":true,"problems":[]}}}
```

- `chain`：`data` 是路径数组，元素 `{nodes,edges,kinds}`；无路径时 `data: []` 且 **exit 0**（实测 `chain /tmp/agent-demo main handler_a --json` → `meta.total=0`，exit 0）。空结果不是错误——Agent 不能把 0 条当成失败。
- `symbols --json`：`meta = {"total":106,"shown":106,"limit":200,"hidden_external":1,...}`；外部符号默认隐藏，需 `--system`。
- `export`：每行固定 `{"schema_version":4,"table":"symbols","row":{...}}`；`row` 用物理列名；行序不保证稳定（data-schema §2）。
- 成功命令 stderr 仍有 Node 的 `ExperimentalWarning: SQLite is an experimental feature...` 两行（所有命令实测都出现）。

### 3.4 实测性能（rxrpc 38 TU 语料）

| 动作 | 命令 | 结果 |
| --- | --- | --- |
| 全量导出 | `luoshu export /mnt/d/code-space/rxrpc --format ndjson --out /tmp/rxrpc.ndjson` | **43,420 行 / 9 张表 / real 1.31s**（symbols 5053、refs 4257、inherits 0、tus 38、unresolved 154、bindings 8149、points_to 4279、def_use 21395、entries 95） |
| 索引（全量） | 既有报告 `rxrpc-q1-p1-final.md` | 461.6s（首次）/ 344.6s（AST）/ 378.2s（SVF） |
| demo 导出 | `luoshu export /tmp/agent-demo --format ndjson` | 约 130 行 def-use 级别，<0.3s |

### 3.5 实测 ID 稳定性

同一份 demo 源码复制到两个路径分别索引，对比 `symbols.usr` 集合：

| 实验 | 结果 |
| --- | --- |
| 同内容、不同根（`/tmp/agent-demo` vs `/tmp/agent-demo-b`） | 107 个 USR 中 **104 相同、3 不同**；3 个差异全是宏：`macro:ENGINE_H@/tmp/agent-demo/include/engine.h` 等，**USR 内嵌绝对路径** |
| 同一路径重复索引 | USR 集合 sha256 完全一致（`719774a7…`），符号级 ID 稳定 |
| 调用边 | `call_edges.id` 为自增整数，**重索引后变化**（data-schema §3.2 明确）；跨图谱比较须用自然键 `(caller_usr, callee_usr, file, line, col, kind)` |
| 其它自增表 | `unresolved.id`、`points_to.id`、`bindings.id` 同样不稳定；`points_to.edge_id` 引用 `call_edges.id`，仅库内含义 |

### 3.6 外部引用与未解析占位符

- 外部符号（如 `printf`）有真实 USR：`{"usr":"c:@F@printf",...,"is_external":1,"linkage":"external","file":"/usr/include/stdio.h"}`——外部引用不是占位符。
- 占位符 `<external>` 只用于**入口点无入边时补的调用边**：`entry-rules.ts:244` 写 `callerUsr: '<external>'`，calleeUsr 是真实入口函数 USR（types.ts:114、index-cmd.ts:323 同口径）。
- 未解析调用点没有独立 ID 列，用自然键 `(site_file, site_line, site_col, callee_raw)`；`unresolved.reason` 6 类：`ptr-field / array-of-fnptr / cross-tu-unavailable / svf-unmatched / ambiguous-name / vararg-fnptr`；`confidence` 4 档：`high/medium/low/none`。

### 3.7 增量与图格式

- `luoshu index /tmp/agent-demo --incremental`：**静默忽略未知 flag**，exit 0，走全量重建（完成行 107 符号）——不存在增量能力。
- `luoshu export /tmp/agent-demo --format dot`：`错误: 不支持的格式: dot（目前仅支持 ndjson）`，exit 2（usage_error）。
- `export --out` 直接用 `openSync(out,'w')` 截断写（export-cmd.ts:112-119），无临时文件 + rename，中途失败会留下半份文件。

## 4. 需求清单（AH-01 ~ AH-10）

每条包含：类型（**复用 Q1 已有出口** / **新增**）、使用场景、现状（实测）、目标、可测验收标准。

### AH-01 稳定标识与占位符契约（复用 Q1 已有出口 + 新增）

**场景**：Agent 把「函数 X 是 sink」「调用边 E 是污点传播路径」写进缓存，下一轮换路径/换机器后按 ID join；跨版本图谱对比。
**现状**：符号 USR 基本稳定（同路径重索引 100% 一致），但宏 USR 内嵌绝对路径（3/107 随根目录漂移，§3.5）；`call_edges.id`/`points_to.id`/`unresolved.id` 是自增整数重索引变化；`<external>` 只出现在调用边 caller_usr（§3.6）。
**目标**：发布「稳定 ID 契约」：
1. 符号 ID = USR，且 USR 生成规则归一化（宏路径改为相对项目根，禁止绝对路径进入 ID）；
2. 边 ID = 自然键（caller_usr, callee_usr, file, line, col, kind），自增 id 降级为「库内序号」；
3. 未解析点 ID = 自然键 `(相对 site_file, site_line, site_col, callee_raw)`；
4. 外部符号不造占位 ID，直接用真实 USR；`<external>` 仅为入口占位边的 caller_usr 值，禁止作为 callee_usr 或独立实体；
5. 未解析占位（如 points_to `[]`）语义：空数组 = 无已知目标且 `unresolved=1`，不是「没有这条记录」。
**验收**：同内容两个不同根导出 `symbols.usr` 差异 = 0（现状 3）；重索引后 USR 集合 diff = 0（现状已达成，加回归用例）；契约文档含上述 5 条 + demo 三宏 e2e（两路径各索引一次、断言 USR 相等）。

### AH-02 增量索引与缓存失效（新增）

**场景**：Agent 循环「改代码/打补丁 → 重跑分析 → 比对结果」；38 TU 语料全量 344.6s 无法每轮重跑。
**现状**：无增量能力；`--incremental` 被静默忽略（§3.7）；全量重建 344.6s（AST）/378.2s（SVF），首次 461.6s。
**目标**：
1. `index --incremental` 以 TU 的 mtime + 内容 hash 判定变更，仅重建受影响 TU 并合并；
2. 合并语义：被改 TU 的 symbols/refs/def_use/points_to/bindings/entries 记录原子替换，被删文件的记录清除，其它层原样保留；
3. 输出结构化变更清单（stdout JSON 或 stderr 固定格式）：changed_tus、removed_tus、affected_edges；
4. 与 `--svf` 组合：SVF 只对变更 TU 或全图重跑时给出明确口径（本需求只要求「明确」，不要求 SVF 增量）。
**验收**：38 TU 语料改动 1 个 TU 后增量重建 ≤5s；changed_tus=1、其他表计数不变；第二次无改动增量 exit 0 且 <1s；增量后 USR 与全量重建一致（AH-01 自然键比对）；无效 flag 场景消失（或明确报错 exit 2）。

### AH-03 导出清单（manifest）与可校验导出（复用 Q1 已有出口 + 新增）

**场景**：Agent/CI 拉取一次图谱快照做离线分析，需要证明「这份导出完整、对应哪个图谱版本、是否被截断」。
**现状**：`export` 全量 43,420 行/9 表 1.31s（§3.4），stdout 纯 NDJSON，统计与行数校验只写 stderr（`[export] 完成: 43420 行 / 9 张表，schema_version=4`）；`--out` 截断直写、无原子性；没有 manifest；行序不保证。
**目标**：
1. 新增 `export --manifest <path>`：输出 JSON 含 `schema_version`、`generated_at`、`clang_version`、`svf_version`、`project_root`、每表 `{table, rows, source_hash}`、图谱文件 sha256、工具版本；
2. `--out` 改为「临时文件写完后 rename」，失败不留半文件；支持 `--out -`（stdout 直出）；
3. 导出结束在 stdout 之外的固定位置（stderr 或 manifest）给出可校验计数，消费方无需解析日志文本；
4. 行序按主键稳定（或提供 `--sort`）。
**验收**：manifest 字段齐全且可由 `status --json` 交叉核对；43,420 行导出时 manifest rows = stderr 统计 = 库内 COUNT(*)；导出中途 kill 不残留半文件；连续两次导出 manifest 的 `source_hash` 一致。

### AH-04 图格式导出（新增）

**场景**：Agent/LLM 把调用图交给图算法（networkx/Neo4j/GraphML）或生成可视化报告；人工审查入口→sink 路径。
**现状**：仅 NDJSON；`--format dot` 报错 exit 2（§3.7）；无节点/边标签约定。
**目标**：支持 `--format dot|graphml|edges-json`：
- 节点标签带 `kind`、`file:line`、`qualified_name`；边带 `kind`（direct/virtual-cha/indirect-svf/external-entry）、`confidence`、`call_site`；
- 可 `--nodes`/`--edges` 子集导出；大图可 `--subgraph <function>`（先不做，列为后续）；
- 格式给出稳定 schema（字段名、缺省值）。
**验收**：demo 导出 DOT 可被 graphviz `dot -Tsvg` 解析；节点数 = symbols 数、边数 = 调用边数 + 继承边数；graphml 用标准解析器可读；非法 `--format` exit 2。

### AH-05 查询接口规范化（复用 Q1 已有出口 + 新增）

**场景**：Harness 以代码调用查询（不靠 shell 拼文本）；脚本化批量查询需要稳定包络与错误码。
**现状**：7 个查询命令（symbols/callees/callers/chain/reach/flow/entries）与 stats/status 已有 `--json`/`--ndjson`（包络 schema_version "1"，成功 stdout 单行、失败单行 JSON + exit 1/2，共 9 个机器可读命令）；无库级 API、无 MCP/LSP、无 JSON Schema 文件；未知 flag 静默忽略（`--incremental` 实测）；成功命令 stderr 恒有 ExperimentalWarning 两行。
**目标**：
1. 发布机器可读契约：JSON Schema（或 OpenAPI）覆盖 stats/symbols/callees/callers/chain/reach/flow/entries/status，随版本入库；
2. 提供至少一种进程内接口：`@luoshu/query` 库导出 typed 函数，或 MCP server（供 LLM Harness 直接挂载）；
3. 未知 flag → exit 2 并列出可用 flag；`--json` 模式 stderr 为空（抑制 ExperimentalWarning）；
4. 分页/截断语义保持并写入 schema（`meta.limit/total/shown`）。
**验收**：9 个命令输出逐条过 JSON Schema 校验；未知 flag exit 2；`--json` 成功时 stderr 为空；库/MCP 接口对 demo 的查询结果与 CLI 一致（逐字段 diff=0）。

### AH-06 图谱新鲜度信号（新增）

**场景**：源码已改、图谱未重建时 Agent 仍能查询——必须知道「这份数据是旧的」，否则误报。
**现状**：查询使用旧图谱静默成功（历史实测：改一行后 symbols 仍返回旧行号，exit 0）；`stats --json` 有 `generated_at`，人类输出不显示；无 stale 判定字段。
**目标**：
1. 查询结果包络增加 `data.freshness = {generated_at, stale, changed_tus, checked_tus}`：用 `tus` 文件列表的 mtime 与 `generated_at` 比对采样；
2. `status --json` 增加同一字段；人类输出打印一行警告（不阻塞 exit 0）；
3. 口径声明：mtime 判定是启发式，`stale=true` 不一定是语义变更，`stale=false` 不代表绝对准确。
**验收**：改任一 TU 源文件后任意查询返回 `freshness.stale=true` 且 `changed_tus≥1`；重新索引后 false；未改动时 false 且 exit 0；`status --json` 与查询结果口径一致。

### AH-07 未解析与置信度语义化（复用 Q1 已有出口 + 新增）

**场景**：Agent 决定「沿这条低置信边继续挖」还是「此路不通、记录缺口」；召回率评估要按原因统计。
**现状**：`unresolved` 6 类 reason、4 档 confidence（§3.6）；demo 未解析 2 行（ptr-field 1、ambiguous-name 1）；`status.resolve_rate` 口径为「resolved/(resolved+unresolved)」（demo 0.333；rxrpc 报告 0.6%）；`points_to` 用 `unresolved` 0/1 区分空集。
**目标**：
1. `status --json` 增加 `unresolved_by_reason`、`unresolved_by_confidence`、`points_to_by_context` 汇总；
2. 导出行与查询结果统一 `confidence` 枚举（high/medium/low/none）并写入契约；
3. 新增 `explain <site>`（或 `unresolved --explain`）输出命中规则与 fallback 建议（如「建议开 --svf」）；
4. 「空 points_to_set」与「无记录」在契约中显式区分（保留现状语义）。
**验收**：demo `status --json` 的 by_reason 与 `export --tables unresolved` 计数一致；`explain` 对 2 个未解析点各返回一条规则来源；confidence 枚举闭合（schema 校验）。

### AH-08 入口点与 `<external>` 契约（复用 Q1 已有出口 + 新增）

**场景**：漏洞挖掘从入口（syscall/ioctl/netlink/lib-api/exported-symbol）起正向可达分析；Agent 要先选入口集再遍历。
**现状**：`entries` 表 demo 3 条（2 个 lib-api/op-table/g_ops/medium、1 个 process/main/high）；无入边入口补 `<external>` 占位边（caller_usr）；同一函数多规则只保留最高优先级（data-schema §3.9）；入口无入度字段，需自行到 refs 查。
**目标**：
1. `entries`/`entries --json` 增加派生字段 `in_degree` 与 `externally_reachable`（有 `<external>` 边）；
2. `<external>` 语义写入数据契约（只在 caller_usr；不应被当作可 join 的符号）；
3. 入口选择规则文档化（kind/source/confidence 的含义与优先级），`entries --kinds` 过滤保持；
4. 同一函数保留最高优先级规则的规则写明并测试。
**验收**：demo `entries --json` 3 条且每条含 kind/source/confidence/in_degree；`<external>` 只出现在 caller_usr；多规则去重用例通过。

### AH-09 schema 与接口版本兼容（复用 Q1 已有出口 + 新增）

**场景**：Agent 插件与新 CLI、旧图谱混用；导出包跨版本缓存。
**现状**：图谱 `schema_version`=4（行级 `schema_version` 与 `meta.schemaVersion` 一致）；策略为「只增不改、破坏性升大版本、旧图谱只读降级（新表空 + migrationHint）」（data-schema §4）；查询 JSON 有独立的 `schema_version "1"`。
**目标**：
1. 明确区分数值：图谱数据版本（schemaVersion）、查询/导出接口版本（JSON schema_version）、工具版本（0.1.0）；
2. 三个版本号都进入导出 manifest 与查询包络（或至少可查询）；
3. 破坏性变更给 CHANGELOG + 迁移说明；旧版本消费方有可观测降级路径（报错码/`migration_hint` 字段）。
**验收**：导出 manifest 同时含三个版本号；旧图谱（v3）用新 CLI 查询返回 `migration_hint` 而非崩溃；文档策略与实现一致。

### AH-10 准确率/召回率验收基准（新增）

**场景**：「世界领先」需要可量化、可回归的基线，否则 Q2 无法验收。
**现状**：无准确率/召回率基准；`resolve_rate` 只是解析率（demo 0.333、rxrpc 0.6%），不能代表召回；rxrpc 22 类数据 21 类有数据/21 类可查询（`rxrpc-q1-p1-final.md`）；无对标工具与标注集。
**目标**：
1. 建基准集：rxrpc（38 TU）+ 公开小 CVE/漏洞样本（含真实调用链与 sink 标注），标注集入库（可复跑）；
2. 口径：函数级 CG 召回/精确（对 clangd/ctags/人工标注三方对照）、def-use 覆盖率、入口命中率、未解析率上限；
3. CI 阈值：任一指标相对基线下降超 X% 即失败（X 由 PMO 拍，建议 5%）；
4. 报告可复跑（一条命令产报告 + 数字入仓）。
**验收**：基准报告一条命令生成；基线数字入库并注明语料/commit；CI 对下降报警；口径正文可被外部复核。

## 5. 数据契约

### 5.1 实体与边类型清单（现状，Q2 契约需保持兼容）

| 类别 | 实体/边 | 字段要点 | 稳定性 |
| --- | --- | --- | --- |
| 符号 | `symbols`（18 种 kind：Function/Method/Constructor/Destructor/Class/Struct/Union/Enum/EnumConstant/Field/Parameter/Variable/LocalVariable/Typedef/Macro/Namespace/Template/Unknown） | `usr` 主键、`file/line/col`、`is_external`、`parent_usr`、`signature_info`、`typedef_chain` | USR 稳定（宏路径需归一化） |
| 调用边 | `refs`（物理 `call_edges`） | `caller_usr`/`callee_usr`、`kind`（direct/virtual-cha/indirect-svf/external-entry）、`call_site`、`confidence`、`points_to_set` | 自然键稳定，`id` 不稳定 |
| 继承边 | `inherits` | `derived_usr`/`base_usr`/`access` | USR 稳定 |
| 数据流 | `def_use`（物理 `data_flows`） | `func_usr`、`var_usr`、`kind`（def/use/write-field/read-field/deref/array-index/call-arg/return）、`stmt_kind` | 无主键，按 `(func_usr,file,line,kind,var_usr)` 去重 |
| 指针指向 | `points_to` | `caller_usr`/`var_usr`、`pts_json`（USR 数组）、`context`（init/direct/virtual-cha/indirect-svf）、`unresolved` 0/1 | `id` 不稳定，语义键（caller/var/context）稳定 |
| 实参绑定 | `bindings`（物理 `param_bindings`） | `caller_usr`/`callee_usr`、`call_file/line/col`、`arg_index`/`formal_index`、`mapping`（positional/vararg/default/indirect） | 自增 id 不稳定 |
| 未解析点 | `unresolved`（物理 `unresolved_calls`） | `site_file/line/col`、`callee_raw`、`reason`（6 类）、`confidence` | 自然键稳定 |
| 入口点 | `entries`（物理 `entry_points`） | `func_usr` 主键、`kind`（process/syscall/ioctl/netlink/lib-api/exported-symbol/test/user-defined）、`source`、`confidence` | USR 稳定 |
| 翻译单元 | `tus` | `file`、`flags`、`status`（ok/parse-error）、`note` | 文件路径稳定 |

### 5.2 稳定 ID 规则（Q2 契约）

1. `symbols.usr` 是唯一符号 ID；宏 USR 中的文件路径归一化为相对项目根（`macro:NAME@<relpath>`）。
2. 调用边 ID = `(caller_usr, callee_usr, 相对 file, line, col, kind)`；`call_edges.id` 仅库内序号，不进契约。
3. 未解析点 ID = `(相对 site_file, site_line, site_col, callee_raw)`。
4. 外部符号（`is_external=1`）用真实 USR（如 `c:@F@printf`），**不造占位实体**。
5. 占位符 `<external>` 仅允许出现在调用边 `caller_usr`（入口占位），不得作为 `callee_usr` 或符号主键。
6. 空集语义：`points_to_set`/`pts_json` 为 `[]` 且 `unresolved=1` 表示「无已知目标」，与「无记录」区分。
7. ID 稳定性验收以「同内容不同根」与「同路径重索引」两次比对为准（§3.5 为现状基线）。

### 5.3 schema 版本策略（现状与 Q2 需求）

- **现状**：图谱 `schema_version`=4；`meta.schemaVersion` 与行级 `schema_version` 一致；Q1 内只做增量（新表/新列 + 默认值，不删不改既有列语义）；破坏性变更升大版本并在 CHANGELOG 给迁移说明；旧图谱只读降级（新表空、`migrationHint`）。
- **Q2 需求**（AH-09）：图谱数据版本、查询/导出接口版本（当前 JSON `schema_version "1"`）、工具版本三号分离并同时出现在导出 manifest 与查询包络；旧版本消费方有可观测降级路径。

### 5.4 增量更新语义（现状 vs 需求）

- **现状**：无增量。任何 `index` 都全量重建（344.6s/378.2s 量级，38 TU）；`--incremental` 静默忽略；旧图谱不会被检测为过期（AH-06 缺口）。
- **Q2 需求**（AH-02）：TU 级增量——以 mtime+hash 判定变更；变更 TU 的 symbols/refs/def_use/points_to/bindings/entries 原子替换、删除文件清记录、其余层保留；输出 changed/removed 清单；增量后与全量重建的 USR 集合与自然键边集合必须一致（一致性验收）。

### 5.5 导出格式（现状与 Q2 需求）

- **现状**：`export --format ndjson` 唯一格式；每行 `{schema_version, table, row}`；9 张逻辑表；行序不保证；`--out` 直写；无 manifest/图格式（§3.3、§3.7）。
- **Q2 需求**（AH-03/AH-04）：NDJSON 保持兼容；新增 `--manifest`、原子写、`--out -`；新增 `--format dot|graphml|edges-json`，节点/边带 kind/confidence/call_site 标签；格式 schema 入库。

### 5.6 查询方式（现状与 Q2 需求）

- **现状**：CLI 子命令 + `--json`/`--ndjson`（7 个查询命令 + stats/status，共 9 个机器可读命令）与人读文本；成功 stdout 只有数据、诊断在 stderr；错误包络 `{ok:false,error:{code,message}}`，usage=2、runtime=1；无库 API/MCP/LSP。
- **Q2 需求**（AH-05）：发布 JSON Schema/类型；提供库或 MCP 接口；未知 flag 报错；`--json` 模式 stderr 为空；分页/截断字段进 schema。

## 6. 性能与一致性要求（具体数字与口径）

| 项 | 口径 | 现状实测 | Q2 目标 |
| --- | --- | --- | --- |
| 全量导出耗时 | rxrpc 38 TU，43,420 行，9 表，`export --format ndjson --out` | 1.31s（real） | ≤3s P95；单表 `--tables` ≤1s |
| 查询时延 | demo 107 符号 / rxrpc 5,053 符号：callees/reach/chain | 未单独计量（毫秒级，未验证具体值） | demo ≤100ms；rxrpc 单函数 callees ≤1s |
| 增量重建时延 | 38 TU 改 1 个 TU | 无增量（全量 344.6s） | ≤5s；100 文件改动 ≤60s |
| 全量重建 | 38 TU，无 SVF / 有 SVF | 344.6s / 378.2s（既有报告） | 不劣化（≤+10%） |
| ID 稳定性 | 同内容不同根 / 同路径重索引 | 104/107 相同（3 宏漂移）；重索引 100% | 两者均 100% |
| 导出一致性 | manifest rows = 库内 COUNT(*) | 未实现 manifest | 100% 相等，失败 exit 1 |
| 新鲜度判定 | 采样 TU mtime vs generated_at | 无（静默旧数据） | 改文件后 `stale=true`；误报可接受需文档声明 |

> 说明：耗时数字均为单次实测，机器负载相关；作为验收阈值时取多次中位数，并注明语料、HEAD 与命令。世界领先口径（AH-10）另立基准报告，不与本表混用。

## 7. 现有出口与 Agent 需求的差距（按影响排序）

| # | 差距 | 影响 | 对应需求 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | **无增量索引**：每次全量重建 344.6–461.6s | Agent 无法在代码改动后每轮刷新；CI 成本高；缓存无法增量失效 | AH-02 | §3.7、§3.4 |
| 2 | **无新鲜度信号**：旧图谱静默可用 | Agent 在过期数据上出结论（最致命的正确性风险） | AH-06 | 历史实测改行号不变；stats 人类输出无 generated_at |
| 3 | **ID 部分不稳定**：宏 USR 含绝对路径、自增 id 重索引变化 | 跨轮/跨机器 join 断，缓存失效；points_to.edge_id 仅库内 | AH-01 | §3.5 |
| 4 | **导出缺 manifest/原子性**：统计只在 stderr、`--out` 截断直写 | 无法判断快照完整性；并发/中断产生半文件 | AH-03 | export-cmd.ts:112-119、§3.4 |
| 5 | **无图格式导出** | Agent 需自己拼图算法输入；LLM 可视化与人工审查缺统一格式 | AH-04 | §3.7 `--format dot` exit 2 |
| 6 | **无库/MCP 查询接口、未知 flag 静默** | Agent 只能 shell 调 CLI 解析文本；拼错参数被静默忽略 | AH-05 | §3.2、§3.7 |
| 7 | **未解析/置信语义与准确率基准弱** | 召回无法量化；低置信边无法解释，Agent 难以决定跟/停 | AH-07、AH-10 | §3.6、§6 |

## 8. 待拍板问题（需 PMO/Human 决定）

- **Q-1 世界领先的对标与基准集**：对标 clangd / ctags / codegraph 还是人工标注？基准语料用 rxrpc + 哪些公开 CVE 样本？（决定 AH-10 的验收口径）
- **Q-2 增量语义边界**：TU 级增量（本卡建议）是否足够？SVF 指针分析是否 Q2 必须增量？（决定 AH-02 的耗时目标与工作量）
- **Q-3 查询接口形态**：MCP server、库 API、还是先把 CLI/JSON 契约固化？（决定 AH-05 的实现范围）
- **Q-4 图格式范围**：DOT/GraphML/边表 JSON 三选几？（决定 AH-04 范围）
- **Q-5 占位符命名规范**：`<external>` 与未解析占位由谁定稿、是否允许新增其它 `<...>` 占位？（影响 AH-01 的 ID 契约与下游缓存）

## 9. 验收对照（对应卡 #30 qaChecklist）

| QA 项 | 本文位置 |
| --- | --- |
| ≥8 条需求，每条有场景/现状/目标/可测验收标准 | §4（AH-01~AH-10 共 10 条） |
| 数据契约覆盖实体、边类型、ID 规则、schema 版本、增量语义、导出格式 | §5（5.1~5.6） |
| 性能与一致性要求是具体数字或可测量口径 | §6（含语料与测量命令） |
| 现有出口差距 ≥5 条并按影响排序 | §7（7 条，按影响排序并对应需求编号） |
| 现状描述基于当前 JSON/NDJSON 出口与 CLI 实测 | §3（实测命令与输出）、§10 附录 |
| 只新增 docs/requirements/q2/agent-harness.md，未改代码 | 「交付说明」+ git status 证据（提交时附） |

## 10. 附录：测量命令与原始输出摘录（可复跑）

环境：`wsl -d Ubuntu`，Node v22.17.0、pnpm 10.34.9、clang-18；HEAD `fb62aea`。

```bash
# 1) demo 语料
cp -r examples/demo /tmp/agent-demo && rm -rf /tmp/agent-demo/.luoshu
node_modules/.bin/tsx packages/cli/src/main.ts index /tmp/agent-demo
luoshu stats  /tmp/agent-demo --json
luoshu status /tmp/agent-demo --json
luoshu chain  /tmp/agent-demo main handler_a --json     # data: []，exit 0
luoshu symbols /tmp/agent-demo --json                    # meta.total=106, hidden_external=1
luoshu flow /tmp/agent-demo op_send --json
luoshu entries /tmp/agent-demo --json                    # 3 条入口
luoshu export /tmp/agent-demo --tables refs --format ndjson | head -1

# 2) 大语料导出（rxrpc 38 TU，图谱 12,042,240 字节）
/usr/bin/time -p luoshu export /mnt/d/code-space/rxrpc --format ndjson --out /tmp/rxrpc.ndjson
# real 1.31 / 43,420 行 / 9 表：
# symbols 5053, refs 4257, inherits 0, tus 38, unresolved 154,
# bindings 8149, points_to 4279, def_use 21395, entries 95

# 3) ID 稳定性
cp -r /tmp/agent-demo /tmp/agent-demo-b && rm -rf /tmp/agent-demo-b/.luoshu
luoshu index /tmp/agent-demo-b
diff <(luoshu export /tmp/agent-demo   --tables symbols --format ndjson | grep -o '"usr":"[^"]*"' | sort -u) \
     <(luoshu export /tmp/agent-demo-b --tables symbols --format ndjson | grep -o '"usr":"[^"]*"' | sort -u)
# 104/107 相同；3 个差异为 macro USR 内嵌绝对路径

# 4) 增量与图格式现状
luoshu index /tmp/agent-demo --incremental      # 静默忽略，全量重建，exit 0
luoshu export /tmp/agent-demo --format dot      # 错误: 不支持的格式: dot（目前仅支持 ndjson），exit 2
```

### 原始输出摘录（节选）

```text
[index] 完成 0.2s: 107 符号（项目内 106 + 外部引用 1）, 29 调用边
(direct=23, virtual-cha=4, indirect-svf=1, external-entry=1), 130 条 def-use, 3 个入口
```

```text
[export] 完成: 43420 行 / 9 张表，schema_version=4，输出 /tmp/rxrpc.ndjson
```

```json
{"usr":"c:@F@printf","name":"printf","kind":"Function","file":"/usr/include/stdio.h",
 "line":363,"linkage":"external","is_definition":0,"is_external":1,...}
```

```json
{"schema_version":4,"table":"unresolved","row":{"site_file":".../src/engine.c","site_line":12,
 "caller_usr":"c:@F@run_engine","callee_raw":"g_cb","reason":"ptr-field","confidence":"none"}}
```

## 11. 交付说明与已知限制

- 本文只新增 `docs/requirements/q2/agent-harness.md`，未改 `packages/`、`scripts/` 或任何代码。
- 现状数字来自 §3 的实测（2026-12-04，HEAD `fb62aea`）；「未单独计量」「未验证」处已显式标注，未写臆测数字。
- 已知限制：①性能数字为单次实测，随机器负载波动，仅作量级与阈值参考；②rxrpc 的 `resolve_rate 0.6%` 引自既有验证报告（`delivery/validation/rxrpc-q1-p1-final.md`），本次未重跑；③本文件的文件名与 `docs/README.md` 索引需在合入时处理（见 Thread 的合规说明），不在本卡写作用域内。

---

**版本记录**

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-12-04 | 初稿（卡 #30）：10 条需求、数据契约、性能一致性要求、7 条差距、5 个待拍板问题 |
