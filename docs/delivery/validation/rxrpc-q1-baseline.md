---
title: rxrpc 2027 Q1 验证基线报告
status: draft
owner: 观澜（业务）
reviewers: [承宇, 白砚]
updated: 2026-12-03
scope: 以 D:\code-space\rxrpc 为被测语料，在洛书 0.1.0（HEAD 95d31e5）上全量建图并采集完整性、准确性、丰富性三项度量，作为 2027 Q1 P0 改造前后的对比基线
related: [requirements/2027-Q1.md, design/system-design.md, rxrpc.md]
supersedes: null
superseded_by: null
corpus: rxrpc（Linux 内核 net/rxrpc，38 个 TU、39 个 .c 文件，路径 D:\code-space\rxrpc）
corpus_sha256: a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f
commit: 95d31e5
toolchain: Ubuntu clang 18.1.3 / LLVM 18.1.3；Node v22.17.0；SVF 未启用（间接边 0 条）
---

# rxrpc 2027 Q1 验证基线报告

## 版本记录

| 版本 | 日期 | 变更摘要 | 作者 |
| --- | --- | --- | --- |
| 0.1 | 2026-12-03 | 初稿：在 HEAD 95d31e5 上重跑 rxrpc 全量索引，采集三项度量 | 观澜 |

## 1. 语料与范围

- 语料：`D:\code-space\rxrpc`（Linux 内核 `net/rxrpc` 的独立拷贝），38 个编译单元、39 个 `.c` 文件，另有 `.h`、`Kconfig`、`tests/` 等。
- 编译数据库：语料自带 `compile_commands.json`（38 条，97,443 字节），条目 `directory=/mnt/d/code-space/linux-master`、`file=/mnt/d/code-space/rxrpc/<name>.c`，命令为内核 kbuild 真实参数（`-nostdinc -I./arch/x86/include ... -D__KERNEL__ --target=x86_64-linux-gnu -std=gnu11`，相对 `-I` 依赖 `linux-master` 源码树存在）。
- 语料没有自己的 git 仓库（属于 `D:\code-space` 工作区），因此报告 front-matter 的 `commit` 使用**语料内容指纹**（对 42 个 `.c`/`.h` 文件逐文件 sha256 后聚合）的前 40 位：`a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f`。复算命令见 §7。
- 本次覆盖：全量索引（未启用 SVF）、`stats`/`symbols`/`callees`/`callers`/`reach` 基础查询、直接读图谱库采集三项度量、`nm` 交叉核对。
- 明确不覆盖：SVF 间接调用边（本次未启用，见 §5 限制）、人工全量标注、增量索引与缓存、Windows 原生运行（本机为 WSL2）。

## 2. 方法与环境

### 2.1 环境

| 项 | 值 |
| --- | --- |
| 操作系统 | WSL2 + Ubuntu 24.04.2 LTS（内核 6.6.87.2-microsoft-standard-WSL2） |
| 编译器 | clang-18 = Ubuntu clang version 18.1.3 (1ubuntu1)；LLVM 18.1.3；`llvm-link-18` |
| Node.js | v22.17.0（`node:sqlite`） |
| 抽取器 | `packages/clang/native/luoshu-extract`（由 HEAD 源码用 gcc + libclang-18 现编译，40,120 字节） |
| SVF | 未启用（`--svf` 无） |
| 被测版本 | `D:\code-space\luoshu-code-ds-base` 工作树，detach 于洛书 HEAD `95d31e5` |

### 2.2 可复现命令

以下命令均为 PowerShell（Windows 本机，Node v22.17.0），`wsl` 指向 Ubuntu 发行版：

```powershell
# 1) 在干净工作树上安装依赖（主工作区可能有队友未提交改动，不复用作基线）
git -C D:/code-space/luoshu-code-ds worktree add --detach D:/code-space/luoshu-code-ds-base 95d31e5
wsl -d Ubuntu --cd /mnt/d/code-space/luoshu-code-ds-base -e pnpm install --offline --frozen-lockfile

# 2) 编译抽取器（工作树不含二进制，缺失时 CLI 会回退 ast-dump，内核规模 TU 会 OOM）
wsl -d Ubuntu -e bash -c "cd /mnt/d/code-space/luoshu-code-ds-base && gcc -O2 -Wall -I/usr/lib/llvm-18/include packages/clang/native/luoshu-extract.c -o packages/clang/native/luoshu-extract $(llvm-config-18 --libs --system-libs) -lclang-18 -Wl,-rpath,/usr/lib/llvm-18/lib"

# 3) 全量索引 + 基础查询（脚本在主仓库，驱动干净工作树里的洛书代码；原始输出写临时目录）
cd D:\code-space\luoshu-code-ds
$env:LUOSHU_BENCH_REPO = 'D:\code-space\luoshu-code-ds-base'
node scripts\bench\index-rxrpc.mjs --corpus D:\code-space\rxrpc
Remove-Item Env:LUOSHU_BENCH_REPO

# 4) 三项度量（直接读图谱库）
node scripts\bench\measure-rxrpc.mjs --db D:\code-space\rxrpc\.luoshu\default.graph.db --corpus D:\code-space\rxrpc --sample 30

# 5) 语料指纹
node scripts\bench\corpus-fingerprint.mjs --corpus D:\code-space\rxrpc
```

> `LUOSHU_BENCH_REPO` 用于「脚本在 A 仓库、驱动 B 仓库」：本基线要的是 HEAD 95d31e5 的洛书代码（`D:\code-space\luoshu-code-ds-base`），而 bench 脚本在本仓库，所以第 3 步用该环境变量；不带它时默认用脚本所在仓库。

### 2.3 基线定义

- 主基线：本报告 §3 的实测值（同一语料、同一 HEAD、同一脚本，随时可复跑）。
- 参照基线：旧报告 `docs/delivery/validation/rxrpc.md` 的数值（Linux 7.4.0-rc5、clang 18、8 并发、未启用 SVF）。两者环境与语料版本不同，只作量级参照，不作严格回归判定。

## 3. 结果

| 指标 | 实测值 | 基线值 | 判定 | 说明 |
| --- | --- | --- | --- | --- |
| 完整性·TU 解析覆盖 | 38/38 `ok`，耗时 460.8 秒 | 38/38 | 达标 | `translation_units.status` 全为 `ok` |
| 完整性·符号规模 | 3305（项目内 2852 + 外部 453） | 3305 | 达标（复现旧值） | `stats` 与库内计数一致 |
| 完整性·项目函数 | 519（518 定义 + 1 声明） | 519 | 达标 | 与旧报告同值 |
| 完整性·调用边 | 4163 条，全部 `direct`（virtual-cha=0、indirect-svf=0） | 4163 | 达标（direct 口径） | 间接边为 0 是本次未启用 SVF，不是解析结果 |
| 完整性·悬空边 | 调用方悬空 0、被调方悬空 0 | 0 | 达标 | JOIN `symbols` 后无空引用 |
| 完整性·无调用点边 | 0 条 | 0 | 达标 | 全部 direct 边都有 `file:line:col` |
| 完整性·未解析调用点清单 | 0（无此数据） | — | 未达标（数据缺口） | 见需求 C-01，卡7 实现 |
| 完整性·nm 交叉核对 | nm `T/t` 804 个；图谱缺失 473 个，全部为编译器/宏生成符号（`trace_*` 164、`__SCT__*` 77、`__probestub_*` 77、`__traceiter_*` 77、`perf_*` 77、系统头 `write_sequnlock` 1）；真实项目函数遗漏 0 | 0 遗漏 | 达标（与旧报告一致） | 见 §7.3 命令 |
| 准确性·规则抽样 | 30 条抽 24 条命中（80%） | — | 待定 | 6 条未命中均为宏展开被调（见 §4） |
| 准确性·人工复核调用点 | rxrpc_sendmsg 的 6 条调用边 6/6 位置正确（af_rxrpc.c:550/557/579/599/601/610），调用方归属正确 | 6/6 | 达标 | 见 §7.4 |
| 准确性·宏形态外部边 | 3148 条外部边中 666 条为宏/内建形态（21.2%），如 `_printk`(406)、`__builtin_bswap32`(222)、`__builtin_constant_p`(148)、`IS_ERR`(39)、`PTR_ERR`(33) | — | 待定（噪声） | 宏展开被记成 direct 边；C-01 需带来源标注 |
| 丰富性·可查询类别 | 12 类（符号 8 类 + 调用边/调用点/TU/meta） | 12 类 | 达标（相对自身） | 见 §0.4 数据矩阵 |
| 丰富性·缺失类别 | 8 类（未解析清单、参数绑定、def-use、points-to、入口点、数据流摘要、diff、批量导出） | 0 | 未达标（数据缺口） | 卡7/卡8/C-03/C-08/C-09 |
| 丰富性·关键实体数 | Parameter 1336、Field 678、EnumConstant 94、Variable 72、Struct 89、Union 46、Enum 14、Typedef 4；inherit 0 | — | 达标（相对自身） | 全量符号按 kind 计数 |
| 性能·索引 | 461.6 秒（38 TU，抽取器 8 并发） | 418 秒（旧环境） | 待定 | 环境不同，仅量级参照 |
| 性能·查询 | stats 0.8s、symbols 0.9s、callees 0.9s、reach 1.0s | — | 达标 | 单机冷启动含 node/SQLite 打开开销 |

## 4. 失败样本与原因

| 样本 | 现象 | 根因（文件:行号） | 影响面 |
| --- | --- | --- | --- |
| `ar-internal.h:1101` `test_bit` | 被调记录为 `const_test_bit`/`_test_bit`/`__builtin_constant_p`，规则抽样判定「源码行不含被调名」而失败 | 宏展开后的标识符被当作 direct 调用记录（`packages/clang/native/luoshu-extract.c` 的调用点收集 + `packages/cli/src/commands/index-cmd.ts:200-215` 合并去重），宏名与展开名不一致 | 规则准确性 80%；同为宏的 `IS_ERR`/`PTR_ERR`/`_printk` 等混入 direct 边 |
| `ar-internal.h:1127` `wake_up` | 同上，记录为 `__wake_up` | 同上 | 同上 |
| `ar-internal.h:1598/1601` `min`/`max` | 同上，记录为 `__builtin_constant_p` | 同上 | 同上 |
| `rxrpc_sendmsg` | `callers` 返回 0 个调用者，但实际由 socket 操作表注册（`af_rxrpc.c:1015` `.sendmsg = rxrpc_sendmsg`） | 图谱没有「入口点/函数指针表注册」数据（G-15/C-06） | 无法区分「真无调用者」与「由函数指针表注册」；影响可达性与影响面分析 |
| 间接调用（本次未启用 SVF） | `indirect-svf=0`、`points_to_set` 全空 | 未传 `--svf`（`packages/svf/src/index.ts` 未运行）；旧报告 2449 个间接调用点本次无法计量 | 间接覆盖率不可判定；需 C-01/C-04 |
| ast-dump 回退路径 | 工作树缺抽取器时 `index` 29 秒后进程被 SIGABRT 终止（exit 134） | `packages/cli/src/commands/index-cmd.ts` 在无 `luoshu-extract` 时回退 ast-dump JSON，内核 TU 内存爆炸 | 环境缺失时的失败模式；提示卡 R-06「工具链修复提示」的必要性 |

## 5. 结论与限制

- **可支撑的结论**
  - direct 调用图在 rxrpc 上可复现且位置精确：4163 条 direct 边、0 悬空、0 无调用点，抽查调用点行号与列号正确、调用方归属正确。
  - 符号覆盖完整：nm 的 804 个 `T/t` 中真实项目函数遗漏为 0，剩余未匹配全部是编译器/宏生成符号（trace/perf/probe 桩）。
  - 项目内 519 个函数与旧报告一致，说明本次基线可作为 2027 Q1 改造前的对照点。
  - AST 视野比 nm 更宽：图谱额外记录 188 个项目函数（头文件 `static inline`），这些函数在源码里存在、但 nm 因内联或未被这些 TU 取用而不产生符号。
- **不能支撑的结论**
  - 间接调用覆盖率：本次 0 条 indirect 边，无法得出「多数间接调用可解析」或「不可解析」的结论（旧报告 2449→121 只能作历史参照）。
  - 入口点完整性：`rxrpc_sendmsg` 的 0 调用者是数据缺口导致，不能解读为「无人调用」。
  - 准确性总体水平：仅 30 条规则抽样 + 6 条人工复核，样本小；宏展开噪声（666 条）尚未量化到每条边的正确性。
- **已知限制**
  - 未启用 SVF；`points_to_set` 5 张表全空。
  - 宏展开被记录为独立 direct 被调（`_printk` 等），未附展开来源；C-01 需要 unresolved/来源字段。
  - 语料无 git 仓库，`commit` 用内容指纹代替，需评审认可该口径（见 §7.2）。
  - 索引耗时 461.6 秒，旧报告 418 秒，环境不同（WSL2、抽取器现编译）不可直接比。

## 6. 后续动作

| 缺口 | 落到哪张卡 |
| --- | --- |
| 未解析调用点清单、调用点来源与置信度（C-01） | 卡7（`tsk_01M8XWS3YN6HVKXSCWR3FE`，见 2027-Q1.md §2 C-01） |
| 实参↔形参绑定、入口点数据（C-02/C-06） | 卡7 |
| JSON 数据出口，让基线数据可被脚本消费 | 卡8（R-02） |
| 基线复跑与前后对比报告 | 任务 #11（`tsk_01M8XWS8Y82ZSVDTVR1GKD`） |
| 宏展开/函数指针表噪声治理 | C-01 的「来源标注」与 C-04 的 points-to 持久化 |

## 7. 原始数据附录

### 7.1 日志路径（本机临时目录，随系统清理失效）

- 成功索引：`%TEMP%\luoshu-bench\2026-12-03T12-13-03-836Z\`（`index.log`、`stats.log`、`symbols.log`、`callees.log`、`reach.log`、`summary.json`）
- 度量 JSON：`%TEMP%\luoshu-bench\2026-12-03T12-20-57-283Z\metrics.json`
- 失败索引（ast-dump OOM）：`%TEMP%\luoshu-bench\2026-12-03T12-12-16-744Z\index.log`

### 7.2 语料指纹

```
node scripts/bench/corpus-fingerprint.mjs --corpus D:\code-space\rxrpc
# 聚合 sha256 = a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f6156430cf6f1bd1cff9c3d8f（42 个 .c/.h 文件逐文件 sha256 后再聚合）
# front-matter commit 取前 40 位：a105aa1e30a7fd5ca2b000d17a1b931a7c46a24f
```

### 7.3 nm 交叉核对

```
cd /mnt/d/code-space/linux-master/net/rxrpc && nm --defined-only *.o | awk '$2 ~ /^[Tt]$/ {print $3}' | sort -u | wc -l
# 804
```

- 图谱缺失 473：`trace_*` 164、`__SCT__*` 77、`__probestub_*` 77、`__traceiter_*` 77、`perf_*` 77、系统头 `write_sequnlock` 1。
- 图谱独有 188：头文件 `static inline`（如 `rxrpc_to_server`、`rxrpc_get_next_serial`），nm 因内联/未取用而不发符号。

### 7.4 调用点人工复核（rxrpc_sendmsg，af_rxrpc.c:538 起）

| 行 | 源码 | 边（库内） |
| --- | --- | --- |
| 550 | `ret = rxrpc_validate_address(rx, m->msg_name, m->msg_namelen);` | `rxrpc_sendmsg -> rxrpc_validate_address @550:9` |
| 557 | `lock_sock(sock->sk);` | `rxrpc_sendmsg -> lock_sock @557:2` |
| 579 | `local = rxrpc_lookup_local(sock_net(sock->sk), &rx->srx);` | `rxrpc_sendmsg -> rxrpc_lookup_local @579:11` |
| 599 | `ret = rxrpc_sendmsg_oob(rx, m, len);` | `rxrpc_sendmsg -> rxrpc_sendmsg_oob @599:10` |
| 601 | `ret = rxrpc_do_sendmsg(rx, m, len);` | `rxrpc_sendmsg -> rxrpc_do_sendmsg @601:10` |
| 610 | `release_sock(sock->sk);` | `rxrpc_sendmsg -> release_sock @610:2` |

### 7.5 关键输出摘录

```
[index] 完成 460.8s: 3305 符号（项目内 2852 + 外部引用 453）, 4163 调用边 (direct=4163, virtual-cha=0, indirect-svf=0)
[index] 图谱已保存: /mnt/d/code-space/rxrpc/.luoshu/default.graph.db
符号总数: 3305（项目内 2852 + 外部引用 453）
函数类（项目内）: 519
调用边: 4163 (direct=4163, virtual-cha=0, indirect-svf=0)
继承边: 0
翻译单元: 38
rxrpc_sendmsg 可达 96 个函数（157 条边）
```

## 8. 评审记录

| 日期 | 评审人 | 结论（通过/退回） | 意见与处理 |
| --- | --- | --- | --- |
| 2026-12-03 | 白砚 | 待评审 | — |
