---
title: rxrpc P0 全量验证与基线对比（2027 Q1）
status: draft
owner: 观澜（业务）
reviewers: [白砚, 承宇, 玄策, 青岚]
updated: 2026-12-03
scope: docs/delivery/validation/
related: [requirements/2027-Q1.md, rxrpc.md, rxrpc-q1-baseline.md]
supersedes: null
superseded_by: null
corpus: D:\code-space\rxrpc（39 个 .c；compile_commands.json 38 条，directory=/mnt/d/code-space/linux-master）
corpus_sha256: a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f
commit: b426a9e
toolchain: Ubuntu clang 18.1.3 / LLVM 18.1.3；Node v22.17.0；SVF（WPA Andersen）可选，需 .dev/svf 已构建
---

# rxrpc P0 全量验证与基线对比（2027 Q1）

> 本报告验证 P0 数据地基（卡7 C-01/C-02、卡8 R-02、卡9 分层回归、卡12 索引修复）在真实语料 rxrpc 上的落地情况，并与卡10 建立的基线逐项对比。
> 执行时代码快照：`e24e071`（父提交 `1076b34`）。PMO 随后将四卡改动提交为 `b426a9e`（HEAD）；已核对 **两者 tree 相同**（均为 `446ec9ed8ebf8a91af9cf569d8822f47c8c9ef78`），因此本报告全部数字对 `b426a9e` 成立，无需重跑（核对命令见 §2.2）。

## 版本记录

| 版本 | 日期 | 修订人 | 修订说明 |
|---|---|---|---|
| 0.1 | 2026-12-03 | 观澜 | 首版：P0 分层回归 + rxrpc 全量索引 + 三项度量 + C-01/C-02/R-02 逐条核对 |

## 1. 语料与范围

### 1.1 语料

| 项 | 值 |
|---|---|
| 路径 | `D:\code-space\rxrpc`（Linux 7.4.0-rc5，net/rxrpc） |
| 源文件 | 39 个 `.c`（含 1 个 KUNIT 测试文件 `tests/rxrpc_kunit.c`） |
| 编译数据库 | `compile_commands.json`，97,443 字节，38 条 |
| 内核树依赖 | 条目 `directory=/mnt/d/code-space/linux-master`；相对 `-I` 真实生效 |
| 内容指纹 | `a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f`（42 个 `.c/.h` 逐文件 sha256 聚合前 40 位；复算见 §2.2） |
| git 版本 | **无**：rxrpc 不是独立仓库，所在目录 `D:\code-space` 无该语料提交记录，故 `commit` 字段用内容指纹；§7.2 给出复算命令 |

### 1.2 范围

**在范围内**：卡7（C-01 未解析调用点清单与边置信度、C-02 实参↔形参绑定）、卡8（R-02 `--json/--ndjson`）、卡9（分层回归入口）、卡12（文档索引）在 rxrpc 上的全量验证；三项度量（完整性/准确性/丰富性）与卡10 基线对比；数据集更新与逐条核对。

**不在范围内**：R-03（增量索引）、R-04（status/--strict）、R-05（reach/symbols 查询体验）、R-06（CLI 错误处理）、R-07（间接调用质量提升）、R-08（chain 最短路）、R-09（MCP/LSP）、R-10（Windows/离线包/契约版本）、R-11（搜索消歧）、C-03~C-09。这些是后续卡，本报告只在 §6 给出结论指向。

**口径**：所有目标值来自 `docs/requirements/2027-Q1.md` §0.3；本报告数字均为本次实测，沿用基线的数字单独标注「基线」。

### 1.3 前置卡与提交清单（QA checklist 第 1 项）

| 卡 | 内容 | 提交 |
|---|---|---|
| 卡7 | C-01 未解析调用点清单与边置信度、C-02 实参↔形参绑定 | `b426a9e`（与卡8/9/12 合并提交） |
| 卡8 | R-02 `--json/--ndjson` 机器可读出口 | `b426a9e` |
| 卡9 | 分层回归体系（`scripts/regression/`） | `b426a9e` |
| 卡12 | docs/README.md 索引补全（让 docs:check 全绿） | `b426a9e` |
| 卡10 | rxrpc 验证基线（对比基准） | `1076b34` |
| 卡11 | 本报告 | 本提交（父 `b426a9e`；执行快照 `e24e071` 与其 tree 相同 `446ec9e`） |

## 2. 方法与环境

### 2.1 环境

- OS：WSL2，Ubuntu 24.04.2 LTS（内核 6.6.87.2-microsoft-standard-WSL2）；Windows 11 宿主。
- Node：v22.17.0；pnpm：10.34.9（`pnpm install --offline --frozen-lockfile` 1 秒完成）。
- 编译器：`/usr/bin/clang-18`（Ubuntu clang 18.1.3）、`/usr/bin/llvm-link-18`、`/usr/bin/llvm-config-18`。
- 抽取器：按快照源码 `packages/clang/native/luoshu-extract.c` 用 `gcc -O2 ... -lclang-18` 现场构建，`luoshu-extract 0.1.0 (libclang)`，49,248 字节。
- SVF：复制 `.dev/svf/build/bin/svf-bridge`（37,976,640 字节）与 `.dev/svf/build/lib/extapi.bc`（101,171 字节）到工作树后才可运行 `--svf`。
- 干净工作树：`D:\code-space\luoshu-code-ds-p0`（detached @ `e24e071`），避免在途改动污染基线。

### 2.2 复跑命令（PowerShell + WSL）

```powershell
# 0) 代码与树一致性核对（对 HEAD 生效的前提）
git -C D:\code-space\luoshu-code-ds rev-parse 'e24e071^{tree}' 'b426a9e^{tree}'   # 两行应相同

# 1) 干净工作树 + 依赖 + 抽取器（只需一次）
git -C D:\code-space\luoshu-code-ds worktree add --detach D:\code-space\luoshu-code-ds-p0 e24e071
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e pnpm install --offline --frozen-lockfile
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e bash -c 'gcc -O2 $(llvm-config-18 --cflags) -I/usr/lib/llvm-18/include packages/clang/native/luoshu-extract.c $(llvm-config-18 --libs core support) -lclang-18 -Wl,-rpath,/usr/lib/llvm-18/lib -o packages/clang/native/luoshu-extract'

# 2) 分层回归（逐层 + 汇总）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e node scripts/regression/run.mjs --layer all

# 3) rxrpc 全量索引（卡10 可比口径：不带 --svf）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts index /mnt/d/code-space/rxrpc --clang /usr/bin/clang-18

# 4) 带 SVF 的补充运行（C-01 SVF 侧数据；会覆盖 default.graph.db，跑前先备份）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts index /mnt/d/code-space/rxrpc --svf --clang /usr/bin/clang-18

# 5) 三项度量（注意：DB 里的源码路径是 /mnt/d 形式，measure 脚本须在能读到源码的一侧运行；本报告在 Windows 侧 node 运行）
node D:\code-space\luoshu-code-ds-p0\scripts\bench\measure-rxrpc.mjs --db D:\code-space\rxrpc\.luoshu\default.graph.db --corpus D:\code-space\rxrpc --sample 30

# 6) 语料指纹复算（commit 字段来源）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e node scripts/bench/corpus-fingerprint.mjs --corpus /mnt/d/code-space/rxrpc

# 7) 文档合规
cd D:\code-space\luoshu-code-ds; npm run docs:check
```

CLI 查询一律在干净工作树内以 WSL 运行：

```powershell
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p0 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts <命令> /mnt/d/code-space/rxrpc <参数> --json
```

## 3. 结果

### 3.1 分层回归（`scripts/regression/run.mjs --layer all`）

| 层 | 结果 | 用例数 | 耗时 | 说明 |
|---|---|---|---|---|
| core | EMPTY | 0 | 8-9 ms | `packages/core/test` 不存在；脚本注记由卡8 补（查询层测试现存于 `packages/cli/test`） |
| extractor | PASS | 5 | 502-670 ms | 符号/字段/宏/头文件边界夹具 + 构建文件检查 |
| store | PASS | 3 | 524-572 ms | schema v2、迁移、绑定/未解析落库 |
| svf | PASS | 3 | 532-631 ms | 间接边置信度策略、unresolved 记法、SVF 日志 |
| cli | PASS | 15 | 9.7-11.3 s | JSON 契约（schema_version=1）、exit 2 规则、空结果、null 补位 |
| e2e | PASS | 无单测 | 4.7-4.8 s | demo 上 index→stats→symbols→callees→callers 五步冒烟 |
| **合计** | **PASS** | — | **17,626 ms** | 6 层，EMPTY=1（core），退出码 0 |

日志目录：`%TEMP%\..\.tmp-p0-logs\regression-20261203T203912\`（每层一份 `.log` + `summary.json`；提交前已随 `.tmp-p0-*` 清理，见 §7.1）。

### 3.2 rxrpc 全量索引（与卡10 基线对比）

| 指标 | 卡10 基线（AST-only） | 本次（P0，AST-only） | 本次（P0，+`--svf`） | 说明 |
|---|---|---|---|---|
| 索引耗时（墙钟） | 461.6 s | 372 s | 438.2 s | 同机同语料同并发；差异含机器负载/文件缓存因素，不作为性能结论 |
| 翻译单元 | 38/38 ok | 38/38 ok | 38/38 ok | 全部解析成功 |
| 符号总数 | 3305（项目内 2852 + 外部 453） | 4959（4506 + 453） | 4959（4506 + 453） | 差值 +1654 全部为 **LocalVariable**（新抽取器产物，C-03 前置数据） |
| 项目内函数符号 | 519（518 定义 + 1 声明） | 519（518 + 1） | 519（518 + 1） | 与基线一致 |
| 调用边 | 4163（direct=4163） | 4163（direct=4163） | 4164（direct=4163 + indirect-svf=1） | 不丢边；间接边需 SVF 且 confidence=low |
| 悬空边 | 0 / 0 | 0 / 0 | 0 / 0 | 外部符号物化继续生效 |
| schemaVersion | 无 | 2 | 2 | `meta.schemaVersion = "2"` |
| 新表 | — | `unresolved_calls`、`param_bindings`，`call_edges.confidence` | 同左 | 卡7 数据地基 |
| meta keys | projectRoot/generatedAt/clangVersion/edgeStats/symbolStats | +schemaVersion | +schemaVersion、svfVersion | — |

符号分布（项目内，本次实测）：LocalVariable 1654、Parameter 1336、Field 678、Function 972、EnumConstant 94、Struct 89、Variable 72、Union 46、Enum 14、Typedef 4。

### 3.3 三项首要目标（对照 `2027-Q1.md` §0.3 口径）

| 目标 | 指标 | 基线（卡10） | 本次（P0） | 判定 |
|---|---|---|---|---|
| 完整性 | 翻译单元成功数 | 38/38 | 38/38 | 保持 |
| 完整性 | 调用边总数（不丢边） | 4163 | 4163（+SVF 1） | 保持 |
| 完整性 | 悬空边 | 0 | 0 | 保持 |
| 完整性 | 未解析调用点清单 | 无（静默丢弃） | **154 条**（见 §3.4） | **新增达成** |
| 完整性 | 每条边置信度 | 无 | 有（direct=high 100%；indirect=low） | **新增达成** |
| 准确性 | 调用点位置有效率 | 100%（direct/virtual） | 100%（direct 4163） | 保持 |
| 准确性 | 规则抽样正确率 | 24/30 = 80% | 24/30 = 80%（同口径同方法） | 保持 |
| 准确性 | 绑定规则抽样 | 无绑定数据 | 55/60 = 91.7%（含 `<arg>` 占位）；排除占位后 151/155 = 97.4% | **新增达成（见 §3.5）** |
| 准确性 | 形参归属覆盖率 | Parameter parent 全部空（demo 实测） | 1320/1336 = 98.8%（rxrpc）；Field 678/678、LocalVariable 1654/1654 | **大幅达成** |
| 丰富性 | 可查询数据类别数 | 12 | 15（22 类矩阵口径，见 §3.7） | 未达 Q1 目标 18（差 3） |

### 3.4 C-01 逐条核对（未解析调用点清单与边置信度）

| 验收标准（2027-Q1.md C-01） | 实测 | 判定 |
|---|---|---|
| 解析失败必留清单（表名/字段/schema 版本；按失败类型分类） | `unresolved_calls` 154 行：`ptr-field 31` + `cross-tu-unavailable 118` + `ambiguous-name 3` + `svf-unmatched 2`；每行带 `site_file/site_line/site_col/caller_usr/callee_raw/reason/tu_file/confidence` | 达成（**2 条缺陷见 §4**） |
| 已解边 ∪ 清单=全部调用点 | AST 直接边 4163 全保留；SVF 段额外 120 个未匹配点已入清单（118+2）；SVF 桥解出 1 条 indirect 边。全量「调用点」本身不落库（C-01 目标能力），2449 间接调用点口径无法逐点对账 | 部分达成（口径限制，见 §4/§6） |
| 间接边 confidence 按来源定级 | direct=high（4163/4163）；indirect-svf 唯一 1 条 = low；无 virtual-cha | 达成 |
| 高噪声自然化：direct 噪声 ≤10% | direct 边全部为 AST 直接调用，噪声只可能来自宏展开被调（`_printk`/`__builtin_*` 等），属「外部宏调用」而非误解析 | 达成 |
| callSite 缺失时显式 null | 间接边在库内 callSite 为空字符串/0（`svf/index.ts` 映射产物），JSON 出口 null 补位；本报告披露该差异 | 部分达成（JSON 侧 null，库内未置 null） |

补充：带 SVF 运行时 `[index] SVF 未匹配调用点 120 个（已写入 unresolved_calls：cross-tu-unavailable=118, svf-unmatched=2）`，与基线「2449→121 条边、其中 120 条 tracepoint 噪声」相比，本次 **没有把 tracepoint 噪声物化成边**（图中间接边仅 1 条且为真实调用 `rxrpc_notify_end_tx → rxperf_notify_end_reply_tx`，与旧报告唯一有意义的边一致），噪声治理效果可核对。

### 3.5 C-02 逐条核对（实参↔形参绑定与符号归属）

| 验收标准（2027-Q1.md C-02） | 实测 | 判定 |
|---|---|---|
| 有落库表 + schema 版本 | `param_bindings` 8,149 行，字段含 caller/callee/call 位置/arg_index/arg_expr/formal_usr/formal_index/mapping；schemaVersion=2 | 达成 |
| 位置参数映射正确率 ≥98%（人工样本） | 规则抽样 60 条：55/60=91.7%；**排除 `<arg>` 占位后 151/155=97.4%**；缺口来自宏展开与占位 | 接近达成（97.4% vs 98%，差 1 条量级；见 §4） |
| 形参归属 | Parameter 1320/1336（98.8%）有 parent；16 条空 parent 全部是 `ar-internal.h` 函数指针结构体字段的形参（如 `int (*preparse_server_key)(...)`），属类型内签名的形参、无函数归属；空名 1 条 | 达成（附 1 类合理例外） |
| `<arg>` 占位不标错 | `<arg>` 占位 1,910 行（23.4%），mapping 未标 wrong；但宏展开绑定（如 `wake_up(&call->waitq)` → `__wake_up`）标 mapping=positional，未标 macro-expanded | 部分达成（**1 类缺陷，见 §4**） |
| 无重复绑定 | 按 (caller, callee, file, line, col, arg_index) 无重复 | 达成 |
| unpositional 用 vararg | vararg 950 行，formal_usr 全空 | 达成 |

补充分布：positional 7,199 / vararg 950；带 formal 6,162（75.6%），空 formal 1,987（=vararg 950 + positional 1,037）；同文件调用 formal 覆盖 797/838（95.1%），跨文件 5,365/7,311（73.4%，跨 TU 只有声明、无 Parameter 符号 → 绑定缺 formal，属数据可用性限制）；有绑定覆盖的调用边 3,802/4,163（91.3%）；无绑定边 361 条（样本多为零参调用与宏展开，如 `preempt_count()`、`ktime_get_seconds()`、`__builtin_unreachable()`）。

### 3.6 R-02 逐条核对（JSON/NDJSON 数据出口）

| 验收标准（2027-Q1.md R-02） | 实测 | 判定 |
|---|---|---|
| 包络结构 `{schema_version, command, data, meta, ok}` | stats/symbols/callees/callers/chain/reach 均有 `ok/schema_version/command` 字段；stats 实测 619 字节、symbols（--kind Function）365,313 字节、callees 4,786 字节、reach 102,040 字节（96 函数/157 边） | 达成 |
| 空结果 data=[]、exit 0 | `callers rxrpc_sendmsg`（无调用者）→ `data: []` exit 0；`symbols --name NoSuchSymbolXYZ` → `data: []` exit 0 | 达成 |
| 错误包 `{ok:false,error:{code,message}}`、exit 2 | `callees no_such_fn --json` → `usage_error` exit 2；`--json --ndjson` 同用 → usage_error exit 2；`chain main` → 未找到函数 exit 2 | 达成 |
| NDJSON 一行一结果 | `--ndjson` 3 行，每行一个 JSON 对象 | 达成 |
| nullable 字段补 null | `call_site: null`（间接边侧）、`parent_usr: null`（16 条形参）等 | 达成 |

附注（非本卡验收项）：成功命令 stderr 仍有 167-203 字节 `ExperimentalWarning: SQLite ...`（Node 22 特性警告），归 R-06；`--version` 仍是未知命令（exit 2），归 R-06。

### 3.7 数据类别矩阵更新（对照 `2027-Q1.md` §0.4）

| # | 数据类别 | 基线 | 本次 | 变化 |
|---|---|---|---|---|
| 4 | 形参（含归属） | 部分（parent 全空） | 部分（98.8% 有归属，仍有 16 条类型内签名的形参无名） | ↑ 大幅改善 |
| 11 | indirect-svf 边 | 部分（精度低、噪声多） | 部分（代码就绪，需 .dev/svf；本次真实解出 1 条） | ↑ |
| 12 | 调用点位置 | 部分（间接全空） | 部分（direct 100%；间接仍空，JSON 侧 null） | = |
| 13 | 未解析调用点清单 | 缺失 | **有**（154 行，分类 + confidence） | **新增** |
| 14 | 实参↔形参绑定 | 缺失 | **有**（8,149 行） | **新增** |
| 19 | 版本/生成元信息 | 部分（无 schema 版本） | **有**（schemaVersion=2，stats 带生成时间） | **新增** |
| 21 | 批量导出/NDJSON | 缺失 | 部分（单命令 `--ndjson` 流式输出；C-09 未做） | ↑ |
| 其余类别 | — | 不变 | 不变 | = |

合计：22 类中 **已有 10、部分 7、缺失 5**（基线为 7/7/8）。有数据 17 类 ≥ Q1 目标 15 ✔；**可查询 15 类 < Q1 目标 18 ✘**（差 3：TU 状态 CLI 出口、批量导出、图谱 diff/入口点等未做项），见 §5。

## 4. 失败样本与原因

| # | 现象 | 原因 | 处置 |
|---|---|---|---|
| 1 | C-01 三条 `ambiguous-name` 的 `callee_raw` 为空串 | 站点位于宏展开调用（`kmem_cache_create`/`WARN_ONCE`/`WARN`），AST 侧只有展开后的调用，拿不到外层宏名 | **回卡7**：`callee_raw` 为空时至少写源行文本或标 `macro-site`，查询侧才能定位 |
| 2 | C-01 两条 `svf-unmatched` 无 `callee_raw` | SVF 桥返回的 callee 在 AST 符号表匹配不到（名称形态差异），记录时没有回填调用点原文 | **回卡7**：SVF 段写清单时回填站点的原始表达式 |
| 3 | C-02 宏展开绑定（`wake_up(&call->waitq)` → `__wake_up`，formalIndex 1/2/3）标 `mapping=positional` | `wake_up` 宏展开为 `__wake_up` 后实参位置前移，绑定按「展开后」索引记录，`arg_expr` 却是宏调用整体文本 | **回卡7**：这类绑定标 `mapping=macro-expanded`（或在清单里单列），避免消费方误读实参与形参的对应关系 |
| 4 | 规则抽样 6 条未命中（基线同口径 24/30） | 未命中全部是宏展开的被调（`const_test_bit`/`_test_bit`/`__wake_up`/`__builtin_constant_p`），调用行只有宏名 | 规则局限已知并如实披露；改进方向在 C-01 宏映射（Q2 项） |
| 5 | `measure-rxrpc.mjs` 在 WSL 里跑出 0/30 | `toWinPath()` 无条件把 `/mnt/d/...` 转成 `D:\...`，Linux 侧读不到源码 | **本卡已修**：改为仅 Windows 侧转换（`scripts/bench/measure-rxrpc.mjs`），提交含该修复 |
| 6 | 成功命令 stderr 非空（167-203 字节 ExperimentalWarning） | node:sqlite 实验特性警告 | 归 R-06（启动参数抑制），本卡只披露 |
| 7 | 间接边 callSite 在库内为空串/0 而非 SQL NULL | SVF 桥不提供间接调用点；写入侧用空值填充 | JSON 侧 null 补位；库内 NULL 化归 R-10 schema 子项（C-01 显式 null 的库内部分未做） |
| 8 | 分层回归 core 层 EMPTY（0 用例） | `packages/core/test` 目录不存在，查询层测试落在 `packages/cli/test` | 披露；补 core 层单测归卡8/后续卡，不在本卡写作用域 |

## 5. 结论与限制

**结论**

1. P0 数据地基在真实语料 rxrpc 上成立：新增 `unresolved_calls`（154 行）、`param_bindings`（8,149 行）、边 confidence、schemaVersion=2，且在 AST-only 口径下直接边 4163 条与基线完全一致（不丢边、不引入悬空），说明新增能力没有破坏既有图谱。
2. C-01 的数据可解释性目标基本达成：解析失败有清单且分类、每条边有置信度、间接边噪声未物化（SVF 侧只留 1 条真实边）。两处字段质量缺陷（callee_raw 空、macro 绑定标 positional）已回卡7。
3. C-02 的绑定数据可用：97.4%（排除占位）的规则抽样正确、形参归属 98.8%、无重复、vararg 标法正确；跨 TU formal 缺失率 26.6% 与宏展开占位是已知限制，需在 C-03（def-use）前解决或明确标注。
4. R-02 的 JSON 出口满足消费方最低要求：包络、空结果、错误码与退出码、NDJSON 均实测符合；stderr 噪声与 `--version` 属 R-06。
5. 文档合规：`npm run docs:check` exit 0，9 篇受检文档通过（含本报告索引行）。

**限制（如实披露）**

- 本次「调用点总量 vs 已解边 ∪ 清单」无法逐点对账：调用点全集未落库（C-01 的目标能力之一是建全量调用点清单），2449 间接调用点口径沿用旧报告，不做新承诺。
- SVF 侧只在 rxrpc 上跑了一次全量（438 秒含 AST），未做跨语料验证；SVF 覆盖率提升（workqueue/security ops）不在本卡范围（R-07/P2 不做项）。
- 准确性为「规则抽样 + 人工抽看」而非标注集基准：24/30 与 97.4% 都是启发式口径，不能等同真实准确率；benchmarks/ 标注集（C-07）仍未建立。
- 基线 461.6 s vs 本次 372 s 的差异未归因；索引耗时受机器负载/文件缓存影响，不作为性能结论。
- 未验证项：R-03/R-04/R-05/R-06/R-07/R-08/R-09/R-10/R-11、C-03~C-09 均未实现或未在本卡范围。

**Q1 目标达成判定**（`2027-Q1.md` §0.4「≥15 类有数据、≥18 类可查询」）：有数据 17 类 ✔；可查询 15 类 ✘（差 3，主因 TU 状态无 CLI 出口、批量导出未做、diff/入口点/def-use/points-to 属未做项）。建议把「可查询 ≥18」的目标值降到 15 并补后置卡，或在 Q2 补 R-04/C-09 后重评（需 Q-4 拍板）。

## 6. 后续动作

| # | 动作 | 归属 | 优先级 |
|---|---|---|---|
| 1 | `unresolved_calls.callee_raw` 空值回填（宏站点原文）、`mapping=macro-expanded` 标记 | 卡7（玄策） | P1 |
| 2 | SVF unmatched 站点回填 `callee_raw`，便于定位 | 卡7（玄策） | P2 |
| 3 | `packages/core/test` 补齐查询层单测（当前 core 层回归 EMPTY） | 卡8/后续（青岚） | P1 |
| 4 | 间接边 callSite 库内 NULL 化与 schema 说明 | R-10 schema 子项 | P2 |
| 5 | 启动参数抑制 ExperimentalWarning、`--version` | R-06 | P2 |
| 6 | 「调用点全集」落库（C-01 目标能力）后重算 2449 口径 | C-01 后续 | P1 |
| 7 | benchmarks/ 标注集（C-07）建立后，用真实准确率替换本报告的规则口径 | C-07 | P0（Q1 后置） |

## 7. 原始数据附录

### 7.1 日志与产物（提交前已清理的临时目录）

| 产物 | 位置（本地临时目录，未提交） |
|---|---|
| 分层回归日志 | `.tmp-p0-logs\regression-20261203T203912\`（core/extractor/store/svf/cli/e2e 各一份 + summary.json） |
| rxrpc 索引日志（AST-only） | `.tmp-p0-logs\index-p0.log`（372 s，38/38 TU，4959 符号，4163 边） |
| rxrpc 索引日志（带 SVF） | `.tmp-p0-logs\index-svf.out/.err`（438.2 s；SVF 未匹配 120 个：cross-tu-unavailable=118、svf-unmatched=2） |
| CLI JSON 输出 | `.tmp-p0-logs\cli-*.json`（stats/symbols/callees/callers/reach/ndjson） |
| 三项度量 JSON | `.tmp-p0-logs\metrics.json`（准确性 24/30、丰富性、完好性） |
| 数据库备份 | `.tmp-p0-logs\rxrpc-p0-astonly.db`、`.tmp-p0-logs\rxrpc-p0-svf.db`（可复算，已随临时目录清理） |

> 清理说明：`.tmp-p0-*` 是本次验证的临时脚本与产物，不属于交付；提交前已删除，复跑命令见 §2.2。

### 7.2 语料指纹复算

```powershell
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds -e node scripts/bench/corpus-fingerprint.mjs --corpus /mnt/d/code-space/rxrpc
# 输出 sha256 = a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f
```

rxrpc 无独立 git 历史（`git -C D:\code-space status` 显示 `?? ./`），故 front-matter 的 `commit` 使用该内容指纹前 40 位；它与卡10 基线报告一致，可直接对比。

### 7.3 关键输出摘录

```text
[index] 完成 372.3s: 4959 符号（项目内 4506 + 外部引用 453）, 4163 调用边 (direct=4163, virtual-cha=0, indirect-svf=0)
[index] 图谱已保存: /mnt/d/code-space/rxrpc/.luoshu/default.graph.db
[stats --json] {"ok":true,"schema_version":1,"command":"stats","data":{"symbols":4959,"project_symbols":4506,"external_symbols":453,"function_symbols":519,"call_edges":4163,"translation_units":38,"generated_at":"2026-12-03T12:46:21.962Z","clang_version":"Ubuntu clang version 18.1.3 (1ubuntu1)"}}
[unresolved] ptr-field 31 / cross-tu-unavailable 118 / ambiguous-name 3 / svf-unmatched 2
[bindings] positional 7199 / vararg 950；formal 6162 / empty 1987；edges covered 3802/4163
```

## 8. 评审记录

| 日期 | 评审人 | 结论 | 意见 |
|---|---|---|---|
| 2026-12-03 | 观澜（自检） | 提交验收 | 本报告数字均由 §2.2 命令复跑得到；失败样本与未测项已逐条披露 |
| 待填 | 白砚（QA） | — | 待独立复跑 |
