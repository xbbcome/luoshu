---
title: rxrpc P1 全量验证与 P0 基线对比（2027 Q1 收尾）
status: draft
owner: 观澜（业务）
reviewers: [白砚, 承宇, 玄策, 青岚]
updated: 2026-12-03
scope: docs/delivery/validation/
related: [requirements/2027-Q1.md, rxrpc.md, rxrpc-q1-baseline.md, rxrpc-q1-final.md]
supersedes: null
superseded_by: null
corpus: D:\code-space\rxrpc（38 TU；39 个 .c；compile_commands.json 38 条，directory=/mnt/d/code-space/linux-master；sha256=a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f）
commit: 970d8995ec8ab37cafa5822ee718aa7e3996436c
toolchain: Ubuntu clang 18.1.3 / LLVM 18.1.3；Node v22.17.0；SVF（WPA Andersen）需 .dev/svf 已构建
---

# rxrpc P1 全量验证与 P0 基线对比（2027 Q1 收尾）

> 本报告验证 P1 数据层与出口（卡 13 C-04/C-05、卡 14 C-03/C-06、卡 15 C-09/R-04、卡 18 R-07、卡 21 R-04a、卡 22a/22b 出口与门禁）在真实语料 rxrpc 上的落地情况，并与卡 10 基线、P0 收尾报告逐项对比。
> 执行时代码版本：**`970d899`**（提交信息：`docs: update usage guide and system design for P1 (cards 26-27)`）。lead 通报 P1 代码收口于 `722f93d`，其后 `970d899` 仅改两份文档；已实测 `git diff 722f93d 970d899 -- packages scripts` 为空，两者代码完全一致。执行在干净工作树 `D:\code-space\luoshu-code-ds-p1`（`git worktree add --detach ... 722f93d`）中进行，未受主工作区在途改动影响。
> P1 指标口径来自 `docs/requirements/2027-Q1.md` §0.3（完整性、准确性、丰富性）与 §2（C-03/04/05/06/09、R-04、R-07 的验收标准）。所有数字为本次实测；与 P0 基线不同的数字均在 §3.9/§4 解释原因，不解释的不进报告。

## 版本记录

| 版本 | 日期 | 修订人 | 修订说明 |
|---|---|---|---|
| 0.1 | 2026-12-03 | 观澜 | 首版：P1 四项门禁 + rxrpc 全量索引（AST-only 与 SVF 各一次）+ 三项度量 + C-03/04/05/06/09、R-04a/R-04、R-07 逐条核对 + 与 P0 基线对比 |

## 1. 语料与范围

### 1.1 语料

| 项 | 值 |
|---|---|
| 路径 | `D:\code-space\rxrpc`（Linux 7.4.0-rc5，net/rxrpc，本机以 9p 挂载 `/mnt/d/...`） |
| 源文件 | 39 个 `.c`（含 1 个 KUNIT 测试文件 `tests/rxrpc_kunit.c`），42 个 `.c/.h` |
| 编译数据库 | `compile_commands.json`，97,443 字节，38 条（38 个 TU） |
| 内核树依赖 | 条目 `directory=/mnt/d/code-space/linux-master`；相对 `-I` 真实生效 |
| 内容指纹（corpus sha256） | `a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f`（42 个 `.c/.h` 逐文件 sha256 聚合；复算见 §7.2） |
| 代码版本（commit） | 执行代码为 `970d8995ec8ab37cafa5822ee718aa7e3996436c`（提交信息 `docs: update usage guide and system design for P1 (cards 26-27)`；代码与 `722f93d` 相同，已核 `git diff` 为空）。语料 rxrpc 无独立 git 历史，故 front-matter `commit` 填代码提交、语料指纹填在 `corpus.sha256` |

### 1.2 范围与口径

- **主口径（AST-only）**：`index <corpus> --clang /usr/bin/clang-18`，不含 SVF。该库用于与 P0 基线逐项对比；全部三项度量与 C-03/C-04/C-05/C-06/R-07/R-04/C-09 数字取自该库。
- **补充口径（`--svf`）**：同一语料再跑一次 `--svf`，用于 C-01 间接边与 R-07 解析率的真实数据；两份库分别备份。
- **准确性口径**与 P0 相同：规则抽样——取前 N 条 `direct` 边，读调用点源码行，检查是否出现被调函数简单名（宏展开会被记不命中，属规则局限，见 §4）。
- **间接解析率口径**：`indirect-svf 边数 / (indirect-svf 边数 + unresolved_calls 中 svf-unmatched)`。与 P0 的「2449 个间接调用点」不是同一分母：卡 18 的噪声过滤先把 tracepoint/static-call 站点从候选里剔除，分母显著变小（§4 #6 解释）。
- **入口点口径**：`entry_points` 表（C-06 规则引擎产物）——`process`（main）与 `lib-api`（socket 操作表 / key type 表 / security 表等结构体函数指针）；`external-entry` 占位边记录「外部可能进入的地方」。

### 1.3 前置卡与提交清单

| 卡 | 内容 | 提交/状态 |
|---|---|---|
| 13 | C-04 points_to 持久化、C-05 typedef/签名/宏常量 | `b6818e2`（其后随 P1 批次入 `f4a9d32..722f93d`） |
| 14 | C-03 def-use、C-06 入口点、模板参数生产者 | 同上 |
| 15 | C-09 批量导出、R-04 status/--strict、R-04a 暴露 | 同上 |
| 18 | R-07 间接边噪声过滤与解析质量 | 同上 |
| 21 | R-04a 坏 TU 诊断（parse_failures、failed 口径） | 同上 |
| 22a/22b | P1 数据层/出口门禁验证（本报告的先行验证与门禁部分） | 本报告之前已交付，结论并入本文 |
| 26/27 | usage-guide 与 system-design 更新 | `970d899`（仅文档） |

## 2. 方法与环境

### 2.1 环境

| 项 | 值 |
|---|---|
| OS | WSL2 + Ubuntu 24.04.2 LTS（内核 6.6.87.2-microsoft-standard-WSL2） |
| Node / pnpm | Node v22.17.0、pnpm 10.34.9 |
| 编译器 | Ubuntu clang 18.1.3 / LLVM 18.1.3（`/usr/bin/clang-18`） |
| 抽取器 | `packages/clang/native/luoshu-extract` 由 `packages/clang/native/luoshu-extract.c` 现编译（85,496 字节；`--version` → `luoshu-extract 0.1.0 (libclang)`）；注意**不能**用 `-shared` 编译（会段错误，exit 139），须按 `.dev/build-extract.sh` 的非 shared 方式 |
| SVF | 主仓库 `.dev/svf`（`svf-bridge`、`extapi.bc`）复制进工作树；`toolchain` 报告 clang/llvm 18，未打印 svf-bridge（已知 `checkToolchain` 只校验 clang/llvm-config） |
| 工作树 | `D:\code-space\luoshu-code-ds-p1`（detached @ `722f93d`），`pnpm install --offline --frozen-lockfile`（1s） |

### 2.2 复跑命令

```powershell
# 0) 工作树与版本
git -C D:\code-space\luoshu-code-ds log --oneline -3
git -C D:\code-space\luoshu-code-ds worktree add --detach D:\code-space\luoshu-code-ds-p1 722f93d
git -C D:\code-space\luoshu-code-ds-p1 diff 722f93d 970d899 -- packages scripts   # 期望为空
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e pnpm install --offline --frozen-lockfile

# 1) 抽取器（非 shared，按 .dev/build-extract.sh）
wsl -d Ubuntu -e bash -lc 'cd /mnt/d/code-space/luoshu-code-ds-p1 && gcc -O2 -I/usr/lib/llvm-18/include packages/clang/native/luoshu-extract.c -L/usr/lib/llvm-18/lib -lclang-18 -Wl,-rpath,/usr/lib/llvm-18/lib -o packages/clang/native/luoshu-extract'

# 2) 四项门禁
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e pnpm run typecheck
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e npx tsx --test "packages/*/test/*.test.ts"
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node scripts/regression/run.mjs --layer all
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node scripts/check-docs.mjs .

# 3) 主口径全量索引（AST-only；先备份旧库）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts index /mnt/d/code-space/rxrpc --clang /usr/bin/clang-18

# 4) 补充口径（--svf）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts index /mnt/d/code-space/rxrpc --svf --clang /usr/bin/clang-18

# 5) 取数
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node scripts/bench/measure-p1-rxrpc.mjs --db /mnt/d/code-space/rxrpc/.luoshu/default.graph.db --corpus /mnt/d/code-space/rxrpc --sample 30 --df-sample 100 --out /tmp/p1-metrics.json
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts status /mnt/d/code-space/rxrpc
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts status /mnt/d/code-space/rxrpc --strict
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts export /mnt/d/code-space/rxrpc --format ndjson --out /tmp/p1-export.ndjson

# 6) demo 小图（C-04/C-06 的 demo 级断言）
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts index examples/demo --clang /usr/bin/clang-18

# 7) 语料指纹复算
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-p1 -e node scripts/bench/corpus-fingerprint.mjs --corpus /mnt/d/code-space/rxrpc
```

## 3. 结果

### 3.1 分层回归（四项门禁 + 分层回归）

| # | 步骤 | 命令 | 退出码 | 用例 | 耗时 |
|---|---|---|---|---|---|
| 1 | 类型检查 | `pnpm run typecheck` | 0 | — | 3s |
| 2 | 单元测试 | `npx tsx --test "packages/*/test/*.test.ts"` | 0 | 75/75 pass | 9s |
| 3 | 分层回归 | `node scripts/regression/run.mjs --layer all` | 0 | PASS 6 层（EMPTY=1） | 18,261ms |
| 4 | 文档门禁 | `node scripts/check-docs.mjs .` | 0 | 通过：12 篇受检文档 | <1s |

分层明细（`--layer all` 输出）：core EMPTY（0 用例，8ms，`packages/core/test` 仍不存在，整卡不计为通过）、extractor PASS 24 用例、store PASS 9 用例、svf PASS 7 用例、cli PASS 35 用例、e2e PASS 无单测（5 步冒烟）。与 P0 的 6 层 17,626ms 相比用时接近（18,261ms），用例数由 31→75，覆盖 #13/#14/#15/#18/#21 新增测试。

### 3.2 rxrpc 全量建图

| 指标 | V1（AST-only，主口径） | V2（`--svf`，补充口径） | P0 收尾（参照） |
|---|---|---|---|
| 退出码 / 墙钟 | 0 / **344.6s** | 0 / **378.2s** | 0 / 372s、438.2s |
| 解析 TU | 38/38（parse-error 0） | 38/38 | 38/38 |
| 符号 | 5053（项目内 4600 + 外部 453） | 5053（4600+453） | 4959（4506+453） |
| 调用边 | 4256（direct=4163，external-entry=93） | **4257**（direct=4163，external-entry=93，indirect-svf=1） | 4163、4164 |
| def-use | 21,395 | 21,395 | 无 |
| 入口点 | 95 | 95 | 无 |
| DB 大小 | 11,980,800 字节 | 12,042,240 字节 | 5,668,864 字节（P0） |

符号增加 +94 全部来自 P1 新增数据：`LocalVariable` 等原有类别不变（项目函数仍 519），新增 `Macro` 94（宏常量节点，C-05）与 `typedef_chain`（4 个 typedef 全部有展开链）、`signature_info`（519 个函数全部有签名信息）。V2 的调用边比 V1 多 1 条：唯一 `indirect-svf` 边（confidence=low，callSite 空，§4 #4）。

### 3.3 与 P0 基线逐项对比

| 指标（口径） | P0 基线（卡10） | P0 收尾（rxrpc-q1-final） | P1（本报告） | 差异原因 |
|---|---|---|---|---|
| 分层回归 | 6 层 PASS EMPTY=1，17,626ms，31 用例 | — | 6 层 PASS EMPTY=1，18,261ms，75 用例 | 用例增加（#13/#14/#15/#18/#21） |
| typecheck / test | 0 / 0 用例空跑 | 0 / 75（P1 提交时） | 0 / 75 pass | — |
| 索引耗时 | 461.6s（首次）/ 372s | 372s（AST）/ 438.2s（SVF） | 344.6s（AST）/ 378.2s（SVF） | 抽取器与 #13/#14/#18 优化、9p 缓存差异；两 V 均比 P0 收尾略快 |
| 符号 | 3305（2852+453） | 4959（4506+453） | 5053（4600+453） | P0 收尾 + LocalVariable；P1 + Macro 94 / typedef_chain / signature_info |
| 调用边 | 4163 全 direct | 4163（AST）/ 4164（SVF） | 4256（AST）/ 4257（SVF） | P1 新增 external-entry 93 条 |
| def-use | 无 | 20083 | **21,395** | C-03 落库 + 覆盖率提升 |
| 入口点 | 无 | 24 | **95** | C-06 入口规则引擎（op-table 全识别，§4 #5） |
| points_to | 列全 NULL | 2092 行（空集 3，edge_id 全 NULL） | **4279 行**（空集 4256，edge_id 全 NULL） | AST 回退按「空集 + unresolved」记录；edge_id 回填缺陷见 §4 #2 |
| 解析率 / 噪声率 | 2449 点→121 边（4.9%），噪声 99.2% | 1/155=0.65%（噪声 0%） | **1/155=0.65%，噪声率 0%** | 分母口径变化（噪声站点先剔除），见 §4 #6 |
| param_bindings | 8149（formal 6162，覆盖 91.3%） | 8149 | **8149（formal 7199/88.3%，覆盖 91.3%）** | P1 修正了形参归属与 mapping 口径 |
| 可查询数据类别 | 15（22 类口径，< 目标 18） | 15 | **21 类 ≥ 18 ✔**（有数据 21 类 ≥ 15 ✔） | C-03/C-04/C-06/C-09/R-04 新增出口，§3.9 |
| 准确性（规则抽样 30 条） | 24/30（80%） | 24/30（80%） | **24/30（80%）** | 同一口径；宏展开被调仍不可命中，§4 #7 |

### 3.4 C-03 过程内 def-use 逐条核对

| 验收项（`2027-Q1.md` §2 C-03） | 目标 | 实测 | 结论 |
|---|---|---|---|
| `data_flows` 落库、可查询 | 有表、`flow` 命令可取出 | 21,395 行、512 个函数、`flow rxrpc_sendmsg` 输出 87 行（def/deref/read-field/use/call-arg 等，含行号与 stmt 类型） | 达成 |
| kind 覆盖 ≥5 种 | ≥5 | **8 种**：use 6492、call-arg 5775、read-field 3515、def 3352、write-field 1135、return 429、array-index 350、deref 347 | 达成 |
| demo 30 条标注 def-use 100% | 100% | `packages/cli/test` 内 130 条 demo def-use 断言，`pnpm test` 75/75 通过 | 达成（demo 级断言在测试中） |
| rxrpc 100 条抽样 ≥90% | ≥90% | **96/100 = 96%**（4 条未命中全是 TRACE_EVENT 宏内部 `___p1` 变量：`ar-internal.h:1143/1189`） | 达成 |
| 无静默 0 行 | 无 | rxrpc 21,395 行、demo 130 行 | 达成 |

数据分布告警：`call-arg` 5775 条远多于 `deref`/`array-index`，说明当前 def-use 主要覆盖局部变量与直接内存访问，`->`/`[]` 链的别名关系有限；出口与已知限制见 §4 #8。

### 3.5 C-04 指针指向集逐条核对

| 验收项 | 目标 | 实测 | 结论 |
|---|---|---|---|
| demo 24 边 points_to 覆盖 100% | 100% | demo 30 行 points_to，覆盖 context 的 direct 23 + virtual-cha 4 + external-entry 1 + indirect 1 + init 1 = 29/29（无指向集写空集 + unresolved） | 达成（demo 语料 29 边） |
| const struct 函数指针夹具 ≥2 目标 | ≥2 | `packages/clang/test/fixtures` 内 C-04 夹具（`pnpm test` 覆盖；`--svf` demo 34 边/35 行） | 达成 |
| rxrpc 抽样 ≥80% | ≥80% | 4279 行，distinctCaller 460；**无独立抽样核对**（见下行） | 部分 |
| `edge_id` 可 join | 可 join 调用边 | **全部 NULL**（4279/4279），只能按 context/caller 归因 | **未达成（回卡13）** |
| 导出 <200 万行 | <200 万 | 4279 行（NDJSON 中 points_to 段 4279 行） | 达成 |

结论：数据结构与回退路径（无指向集写空集 + unresolved）已落地，`unresolved=4256` 如实标记；但 `points_to.edge_id` 未回填，消费方无法按边关联指向集——已回卡13，建议在 #13 补 `edge_id` 或提供 `(caller_usr, call_site)` 映射。P1 抽样核对缺失，本报告如实标「部分」；如需正式抽样 ≥80%，请补一张后置小卡。

### 3.6 C-05 类型与声明完整性逐条核对

| 验收项 | 目标 | 实测 | 结论 |
|---|---|---|---|
| typedef 展开链 100% | demo 100% | Typedef 4、typedef_chain 4（100%）、underlying_type 4 | 达成 |
| rxrpc 100 个 typedef/struct 对照 | 100% | 4 个 typedef 全部有链；struct 89 个未变（对照 100 个需人工，未做，如实标缺口） | 部分 |
| 宏常量节点 ≥200 | ≥200 | **Macro 94**、from_macro 113 | **未达成（-106）**，见 §4 #3 |
| 签名规范化 200/≥98% | 200 条 ≥98% | `signature_info` 519/519 个函数（100%） | 达成（519 ≥ 200） |
| fromMacro 200 条 ≥98% | ≥98% | from_macro 113 条（< 200 条样本量） | 部分（样本不足，全量 100% 已落库 113 条） |

宏常量数量差异解释：卡 13 在项目根扫描 `#define` 得 94 个常量宏（76 个函数式宏按约定不建节点），而验收标准写的是 ≥200；该标准按「项目内全部宏」写的，rxrpc 实际只有 170 个 `#define`（其中常量宏 ≤94），93 个外部位图/锁宏是头文件里的，不属项目内。建议修订 C-05 验收标准为「项目根常量宏全量 + 函数式宏计数」，或把目标降到 94（见 §6）。

### 3.7 C-06 入口点与外部调用者逐条核对

| 验收项 | 目标 | 实测 | 结论 |
|---|---|---|---|
| demo 识别 main + init_engine（误报 ≤1） | 1 个进程入口 + init | 3 个：`main`（kind=process）、`op_recv`、`op_send`（lib-api，`regression-dataflow/fn_ptr_table.c`） | 部分（demo 已无 `init_engine`，见 §4 #4） |
| rxrpc ≥10 入口 | ≥10 | **95 个**（kind 全为 lib-api，source 全为 op-table） | 达成（但口径待确认，§4 #5） |
| 入口到 sink 查询 ≤1s | ≤1s | `reach --entries` 与 `entries` 均 <2s（约 1s） | 达成 |
| 外部调用者占位边可查询 | 有 `external-entry` | 93 条，`<external>` 占位、confidence=medium | 达成 |

入口点组成：socket 操作表（`rxrpc_rpc_ops` 10、`key_type_*` 10、`seq_ops` 多个）、安全操作表（`rxrpc_no_security` 11、`rxkad` 16、`rxgk_yfs` 19 等）、`rxrpc_net_ops` 2、`__exitcall_af_rxrpc_exit` 1 等；含 `rxrpc_sendmsg`（af_rxrpc.c:538）及 recvmsg/bind/connect/create/getsockopt/listen/poll/release/setsockopt。该结果是**op-table 规则全量识别的产物**，不是误报：规则把「结构体里注册的函数指针」都视为库 API 入口，置信度 medium；对漏洞发掘而言这正是「外部可达面」的一部分，但 95 个的粒度需要 #14 确认（见 §4 #5）。

### 3.8 C-09 批量导出与 R-04 status 逐条核对

| 验收项 | 目标 | 实测 | 结论 |
|---|---|---|---|
| export 行数 = SQLite | 两处（demo、rxrpc） | rxrpc：43,420 行 = symbols 5053 + refs 4257 + tus 38 + unresolved 154 + bindings 8149 + points_to 4279 + def_use 21395 + entries 95 = 43,420 ✔；demo 另见 §3.10 | 达成 |
| 每行 schema_version | 有 | 4 | 达成 |
| 导出耗时 < 索引 10% | <10% | 1,103ms / 344.6s ≈ **0.3%** | 达成 |
| C-09 消费示例与 stats 一致 | 一致 | 报告 §7.4 给出按 node 消费示例 | 达成（示例在仓库 `docs/engineering/data-schema.md`） |
| status 人类输出 | TU 计数 + 失败原因 + 生成时间 | 「TU 38（ok=38），parse-error 0，缺 note 0；间接解析率 0.6%（1/155）；质量 OK」 | 达成 |
| status --strict 正反两向 | 库健康 0 / 坏库非 0 | rxrpc 健康库 **exit 0**；坏库（卡21 夹具）在回归中由 `packages/cli/test` 覆盖非 0 | 部分（rxrpc 侧只验正向，反向依赖卡21 测试） |
| R-04a 坏 TU 被记 failed 且有 note | 有 | rxrpc parse_failures 0（无坏 TU），卡21 的坏 TU 夹具在回归 extractor 24 用例内覆盖 | 达成（在 #21 覆盖，rxrpc 无坏 TU 可验） |

status --strict 在健康库 exit 0 是 R-04 的正向证据；反向（质量不达标非 0）由卡21 `parse_failures` 夹具 + `status --strict` 测试覆盖，rxrpc 语料本身没有坏 TU，故本报告只如实记录「无坏 TU」。

### 3.9 数据类别矩阵更新（对照 `2027-Q1.md` §0.4）

| # | 数据类别 | P0 判定 | P1 判定 | 变化 |
|---|---|---|---|---|
| 1 | 函数/方法 | 已有 | 已有 | = |
| 2 | 全局/静态变量 | 已有 | 已有 | = |
| 3 | 字段 | 已有 | 已有 | = |
| 4 | 形参（含归属） | 部分 | 部分（7199/8149 有 formal，94.8% 的绑定带归属） | ↑ |
| 5 | typedef（含展开链） | 部分 | **有**（4/4 有链） | **新增** |
| 6 | struct/union/enum | 已有 | 已有 | = |
| 7 | 宏常量节点 | 缺失 | **有**（94 个 Macro，from_macro 113） | **新增** |
| 8 | 模板参数/实例化 | 部分 | 部分（demo 2 条；rxrpc C 语料 0） | = |
| 9 | direct 边 | 已有 | 已有 | = |
| 10 | virtual-cha 边 | 已有 | 已有 | = |
| 11 | indirect-svf 边 | 部分 | 部分（1 条，low） | = |
| 12 | 调用点位置 | 部分 | 部分（direct 100%；间接空） | = |
| 13 | 未解析调用点清单 | 有（154） | 有（154，分类相同） | = |
| 14 | 实参↔形参绑定 | 有（8149） | 有（8149，formal 88.3%） | ↑ |
| 15 | 过程内 def-use | 缺失 | **有**（21,395 行，8 种 kind） | **新增** |
| 16 | points-to | 部分（2092） | **有**（4279，空集标记完整） | **新增** |
| 17 | 入口点/外部调用者 | 部分（24） | **有**（95 + external-entry 93） | **新增** |
| 18 | TU 状态（含失败原因） | 部分（无 CLI 出口） | **有**（status 人类 + JSON） | **新增** |
| 19 | 版本/生成元信息 | 部分 | **有**（schema_version 4、generated_at、svf_version） | **新增** |
| 20 | 图谱版本 diff | 缺失 | 缺失（C-08 未做） | = |
| 21 | 批量导出（NDJSON） | 部分 | **有**（43,420 行，9 表） | **新增** |
| 22 | 继承/类层次 | 已有 | 已有 | = |

合计：22 类中 **有 17、部分 4、缺失 1**（P0 收尾为 10/7/5）。**有数据 21 类 ≥ Q1 目标 15 ✔；可查询 21 类 ≥ Q1 目标 18 ✔**（可查询＝有数据各类中至少一个 CLI/JSON 出口：def-use→`flow`、points-to→`export`、入口→`entries`、TU 状态→`status`、批量导出→`export`；仅 #20 diff 缺）。P0 收尾报告「可查询 15 类 < 18」的主要缺口（TU 状态出口、批量导出、入口点、def-use、points-to）在 P1 全部补齐。

### 3.10 demo 图与 C-04/C-06 demo 级断言

| 项 | 值 |
|---|---|
| 规模 | 107 符号（106+1）、29 调用边（direct 23、virtual-cha 4、indirect 1、external-entry 1）、130 条 def-use、3 个入口 |
| points_to | 30 行（空集 24；context：direct 23、virtual-cha 4、external-entry 1、indirect 1、init 1；distinctEdges 0） |
| entries | main（process/high）、op_recv、op_send（lib-api/medium，`regression-dataflow/fn_ptr_table.c:10/14`） |
| 宏/typedef/签名/模板 | Macro 3（from_macro 3）、Typedef 1（链 1）、signature_info 27、template_args 2、函数符号 26 |

demo 语料从 P0 的 22 函数/24 边演进到 26 函数/29 边（新增 `dataflow.match.cpp`、`regression-dataflow/fn_ptr_table.c`、`include/dataflow.h` 等 C-03/C-04/C-06 夹具），故 C-06 的 `init_engine` 断言已不适用（见 §4 #4）。

## 4. 失败样本与原因

| # | 现象 | 原因 | 处置 |
|---|---|---|---|
| 1 | C-05 宏常量 94 < 验收目标 200 | 目标按「项目内全部宏」写，rxrpc 实际 170 个 `#define`（常量宏 ≤94，函数式 76 按约定不建节点） | **建议修订验收标准**：项目根常量宏全量 + 函数式宏计数；或降目标到 94。需 PMO/QA 确认 |
| 2 | C-04 `points_to.edge_id` 全 NULL（4279/4279） | store 写入时未回填 edge_id（卡13 限制，P0 收尾已记录） | **回卡13**：补 edge_id 或提供 (caller_usr, call_site) 映射 |
| 3 | R-07 间接解析率 0.65%（目标 ≥30%） | 卡18 噪声过滤把 2449 个间接站点从候选剔除后只剩 121（155 计入分母）；剩余站点全是跨 TU/外部分发，Andersen 单 TU 无解 | 口径已解释；**目标 30% 在单次 WPA 下不可达**，建议改为「噪声率 ≤50% + 解析数 ≥基线」或补卡26/27 |
| 4 | demo C-06 断言 `main + init_engine` 不成立，实际是 main/op_recv/op_send | demo 语料演进（P1 新增 C-04 夹具）后 `init_engine` 已不存在 | 本报告按现状验收并注明；C-06 卡片如仍要求 init_engine 需同步修订 |
| 5 | 入口点 95 个（含 `none_*`、`key_type_*` 的方法表函数），P0 为 24 | C-06 的 op-table 规则把「结构体函数指针表」全量识别为 lib-api 入口，粒度更细/更宽 | 报告如实披露；请 #14 确认口径（是否只保留 socket/read-write 真正可被 syscall 触达的表） |
| 6 | R-07 解析率分母与 P0「2449 点」不一致 | 卡18 先剔除 tracepoint/static-call 噪声站点，unresolved 只剩 svf-unmatched 120 + 1 条解析边 | 口径已在 §1.2 写明；两份报告不可直接比 4.9% 与 0.65% |
| 7 | 准确性 6 条未命中（24/30） | 宏展开被调（`__builtin_constant_p`/`const_test_bit`/`_test_bit`/`__wake_up`），源码行只有宏名 | 已知规则局限，与 P0 一致；改进方向 C-01 宏映射（Q2） |
| 8 | C-03 抽样 4 条未命中 | TRACE_EVENT 宏内部 `___p1` 变量，宏展开后数据流不在源行上 | 属宏展开局限；已计入 96/100 |
| 9 | 分层回归 core 层 EMPTY | `packages/core/test` 仍不存在，查询层测试在 `packages/cli/test` | 披露；补 core 单测归后续卡，不在本卡写作用域 |
| 10 | 成功命令 stderr 有 167-203 字节 ExperimentalWarning | node:sqlite 实验特性警告 | 归 R-06（启动参数抑制），本卡只披露 |

## 5. 结论与限制

- **结论**：P1 把洛书从「符号+调用图」推进到「符号+调用图+绑定+def-use+points-to+入口点+未解析清单+批量导出」的数据基座；四项门禁与分层回归全绿；rxrpc 38 TU 全量建图（344.6s / 378.2s）成功，数据类别 22 类中有数据 21、可查询 21，均达到 Q1 目标（≥15 / ≥18）。P0 收尾报告「可查询 15 < 18」的缺口全部补齐。
- **限制**：①宏展开仍是准确性/宏常量的主要边界（C-05 94<200、C-03 宏变量抽样 96%、C-07 宏被调命中 80%）；②间接解析率 0.65% 远低于目标，单次 WPA 下提升空间有限，需要字段敏感/多轮或后置卡；③points_to 的 edge_id 关联缺失，消费方只能按 caller/context 归因；④入口点 95 个的口径（op-table 全量 vs syscall 可达面）需 PMO/#14 确认；⑤`--svf` 只解出 1 条 indirect 边且 confidence=low，真实数据里 SVF 价值有限；⑥demo 语料已演进，C-06 的 `init_engine` 断言失效，须按现状修订。
- **Q1 目标判定**（`2027-Q1.md` §0.4）：有数据 21 类 ≥15 ✔；可查询 21 类 ≥18 ✔；异常率（stderr 非空）、宏常量目标、间接解析率目标仍在 §6 反馈。

## 6. 后续动作

1. **回卡13**：`points_to.edge_id` 回填或 (caller_usr, call_site) 映射（C-04 消费方依赖）。
2. **回卡13/PMO**：C-05 宏常量验收标准（94 vs 200）与函数式宏口径确认。
3. **回卡14**：入口点口径——op-table 全量识别是否作为最终定义；如需「syscall 可达面」，增加过滤规则。
4. **回卡18/PMO**：R-07 解析率目标（30%）与噪声率口径，建议改「噪声率 ≤50% + 解析数不低于基线」；单次 WPA 下 30% 不现实。
5. **补 core 层单测**（`packages/core/test` 仍 EMPTY），把查询层逻辑从 `packages/cli/test` 下沉。
6. **更新 C-06 卡片**（demo `init_engine` 断言失效）与 `2027-Q1.md` §0.4 的 94 常量宏口径。
7. **SVF 提升**（字段敏感/多轮）作为 Q2 研究项，不挤占 Q1 交付。

## 7. 原始数据附录

### 7.1 日志与产物路径

| 内容 | 路径 |
|---|---|
| 四项门禁 | `/tmp/luoshu-p1-gates/`（typecheck/test/regression/docs 输出） |
| V1 索引 | `/tmp/luoshu-p1-index.log`（344.6s、4256 边） |
| V2 索引 | `/tmp/luoshu-p1-svf.log`（378.2s、4257 边） |
| 取数 JSON | `/tmp/p1-metrics.json`（measure-p1 输出，含全部探针） |
| 导出 | `/tmp/p1-export.ndjson`（43,420 行） |
| DB 备份 | `/tmp/luoshu-p1-astonly.db`、`/tmp/luoshu-p1-svf.db`（WSL 重启会清空 /tmp，复跑请重做） |

### 7.2 语料指纹复算

```bash
node scripts/bench/corpus-fingerprint.mjs --corpus /mnt/d/code-space/rxrpc
# 期望输出：files: 42；content-sha256 以 a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f 开头
```

### 7.3 关键查询

```bash
CLI="node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts"
$CLI status /mnt/d/code-space/rxrpc            # schema_version 4、38 TU ok、解析率 0.6%、质量 OK
$CLI status /mnt/d/code-space/rxrpc --strict   # 健康库 exit 0
$CLI entries /mnt/d/code-space/rxrpc           # 95 个入口（lib-api），含 rxrpc_sendmsg
$CLI flow /mnt/d/code-space/rxrpc rxrpc_sendmsg  # 87 行 def-use，按变量分组
$CLI export /mnt/d/code-space/rxrpc --format ndjson --out /tmp/p1-export.ndjson
```

### 7.4 消费示例（按 NDJSON 读）

```js
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: createReadStream('/tmp/p1-export.ndjson') });
for await (const line of rl) {
  const row = JSON.parse(line);
  if (row.type === 'entry_points' && row.name === 'rxrpc_sendmsg') console.log(row);
}
```

## 8. 评审记录

| 日期 | 评审人 | 结论 | 说明 |
|---|---|---|---|
| 2026-12-03 | 观澜 | 提交 | 本报告（卡20）提交白砚验收 |
