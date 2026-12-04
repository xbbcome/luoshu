---
title: 竞品工具可获取性与本地可复现性核验
status: draft
owner: 玄策（编程）
reviewers: [白砚, 墨渊]
updated: 2026-12-04
scope: 为 #28 数字引用与 #29 对标方法提供依据：Joern、CodeQL CLI、SCIP/Glean、Sourcetrail、Semgrep 的可获取性、许可证与本地可复现性，以及在 demo/rxrpc 上的实测产出与到洛书 schema 的映射差异
related: [requirements/q2/competitors.md, requirements/2027-Q1.md, delivery/comparison/codegraph-1.6.7.md, delivery/validation/rxrpc-q1-final.md]
supersedes: null
superseded_by: null
quarter: 2027-Q2
baseline: fb62aea
---

# 竞品工具可获取性与本地可复现性核验

> 任务：#33（`tsk_01M8ZB61C8BFA75PF5FR08`）。只新增本文档，不改代码；所有实验在仓库外临时目录（`/tmp/...`）进行，工作区未因实验产生改动。
> 采集日期：2026-12-04（Asia/Shanghai）；环境：WSL Ubuntu 24.04.2 LTS（x86_64），Python 3.12.3、pip 24.0、clang-18、cmake 3.28、gcc 13；**无 sudo**。
> 复现口径：本机路径与命令原样记录；哈希用 `sha256sum`；所有「未跑通」都附失败点与证据，不写「已验证」。

## 0. 结论速览

| 工具 | 本机可获取 | 本机可运行 | 能否产出 CG/CFG/DFG | 结论 |
|---|---|---|---|---|
| Joern 4.0.699 | 可（gh-proxy 镜像，1.84 GB） | 未跑（体积+JDK 21 时间成本） | 可（CPG：CG/CFG/DFG） | 只能引用公开数字；本地复现需 ≥25 分钟下载 + JDK |
| CodeQL CLI 2.27.6 | 可（gh-proxy 镜像，418 MB） | 可（`codeql version` 正常） | 数据库可建；查询需 query pack（GitHub 直连不可达） | 只能引用公开数字；本机未能跑出查询结果 |
| SCIP-clang 0.4.3 | 可（149 MB） | **可** | 符号/引用索引（CG 需自行从引用推导，非原生 CG） | **可直接用于同语料符号级对标**；CG 不能直接引用 |
| Sourcetrail | 不可（已停更归档，纯 GUI） | 不可 | 设计上可（GUI 可视化） | 不用于对标 |
| Semgrep 1.188.0 | 可（pip，清华镜像） | **可** | 规则匹配/有限数据流；无 CG/CFG/DFG 导出 | 只用于规则级辅助证据，不能作 CG/CFG/DFG 基线 |
| cscope 15.9（补充） | 可（apt deb 解包，无需 root） | **可** | CG（按名字解析的 callers/callees） | **可作外部 CG 参照（C 语料）** |
| cflow 1.7（补充） | 可（GNU 源码编译） | **可** | 启发式 CG（C） | 仅参考，启发式误差大 |

一句话：#28 报告里 Joern/CodeQL/Sourcetrail 的数字只能来自公开资料；#29 若要「同一语料上的对标」，本环境可直接复现的是 **SCIP-clang（符号/引用）+ cscope（CG）+ Semgrep（规则匹配）**，其中 cscope 的 CG 是「按名字解析、可脚本化」的近似基线，需要显式标注语义。

## 1. 环境与网络事实（决定可获取性的前提）

本机初始状态（探测命令见附录 A）：

- `joern`、`codeql`、`scip-clang`、`semgrep`、`cscope`、`cflow`、`global`、`clangd`、`java`、`javac`、`ctags` 全部 **未安装**；`clang-18`、`cmake`、`gcc`、`python3`、`pip3` 已存在。
- `sudo -n true` 失败 → **无 sudo**，只能走「用户态下载 + `dpkg -x` 解包 / `pip --user` / 源码 `./configure --prefix`」。
- GitHub 直连：`github.com`、`api.github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com` 均返回 **000（连接失败）**；`https://github.com/.../releases/latest` 转 `000`。
- 镜像/替代源：`https://gh-proxy.com` **200**（可代理 GitHub release 资产与 raw 文件）；`https://mirrors.tuna.tsinghua.edu.cn` 与 `http://archive.ubuntu.com` **200**（apt 可用）；`https://pypi.tuna.tsinghua.edu.cn` **200**；`https://api.adoptium.net` **200**（可下载 JDK，供 Joern 使用）；`https://ftp.gnu.org` **200**（可下载 cflow 源码）。
- 结论：**所有「需要从 GitHub Releases 下载」的工具都必须经 `gh-proxy.com` 代理**；这是本环境与「有直连网络」环境的关键差异，任何复现命令都要写明代理前缀。

## 2. 逐工具核验

### 2.1 Joern（CPG 平台）

- 版本/资产：v4.0.699，`joern-cli-linux-x86_64.zip` = **1,843,471,350 字节**；另有 arm64/macOS/Windows 资产。经 `https://gh-proxy.com/https://api.github.com/repos/joernio/joern/releases/latest` 可解析到资产清单，资产 HEAD 请求 200。
- 许可证：**Apache-2.0**（仓库 `LICENSE` 首行 `Apache License Version 2.0`）。
- 安装方式：解压后 `joern` 脚本；**依赖 JDK 21（README 明确：其它版本未充分测试）**，可选 gcc/g++ 用于 C/C++ 系统头发现。
- 联网/账号：资产下载需要 GitHub（本机走代理）；运行本身**离线**（CPG 落本地数据库）。
- 本机状态：**未下载未运行**。原因：1.84 GB × 实测 ~1.3 MB/s ≈ 24 分钟，且需另装 JDK 21；超出本卡时间盒。已备好路线（JDK 可从 Adoptium API/Tuna 镜像获取；Joern 资产经 proxy）——交由 #29 或 CI 决定是否值得。
- 失败点证据：`curl -sI` 直连 GitHub 资产 = 000；proxy HEAD = 200 且 `content-length: 1843471350`。
- 对洛书：Joern CPG 的 Method/Type/Call/CFG/DDG 与洛书 schema 可近似映射，但其调用边是「名字/类型解析 + CHA」的近似；对 C 的宏、函数指针初始化覆盖需实测才能引用。

### 2.2 CodeQL CLI

- 版本/资产：v2.27.6，`codeql-linux64.zip` = **418,527,319 字节**，经 `gh-proxy.com` 下载成功（sha256 见附录 C）。
- 许可证/授权：**GitHub CodeQL Terms and Conditions**（`codeql-cli-binaries/LICENSE.md`）——按用户授权；对 **OSI 开源许可的代码库**可免费使用（生成数据库、CI/分析），**私有/商业代码需 GitHub Enterprise 授权**。本机下载无需账号，运行无需账号；但**使用范围受条款约束**，在对外报告里引用结果时需注明。
- 本机状态：**CLI 可运行**（`/tmp/tools/codeql/codeql/codeql version` → `CodeQL command-line toolchain release 2.27.6`）；**数据库构建成功**：demo（4 个 TU）`--build-mode=none --source-root=/tmp/demo-codeql`，**4 秒**，数据库 **8.4 MB**（relations 891.00 KiB、string pool 2.41 MiB、src.zip 347.13 KiB），日志见 `/tmp/codeql-db.log`。
- 卡点：**查询需要 query pack**（`codeql/cpp-all` 等）。本机 `codeql resolve qlpacks` 为空（CLI bundle 不含 QL 标准库）；标准库在 `github/codeql` 仓库，GitHub 直连 000，代理可下但仓库体积大/时间不够；因此本机**未能跑出任何 CG/CFG/DFG 查询结果**。
- 失败点证据：`codeql resolve qlpacks | grep cpp-all` 无输出；`codeql database analyze` 无法在无 qlpack 时执行。
- 对洛书：CodeQL 的 Function/Variable/Call/DataFlow/CFG 与洛书实体相近，但其「external」处理（库函数建模）与洛书的 `external-entry` 边语义不同；且查询结果依赖 query pack 版本，引用时必须固定 pack 版本。

### 2.3 SCIP / Glean

- SCIP-clang：v0.4.3，`scip-clang-x86_64-linux` = **149,130,288 字节**，Apache-2.0；输入 `compile_commands.json`，输出 SCIP protobuf 索引（`--index-output-path`）；**离线运行**。
- 本机状态：**已下载并运行成功**（demo，见 §3.1）。
- Glean：Meta 开源（`facebookincubator/Glean`），Angle 查询语言、Docker demo 镜像；本机**未尝试**（Haskell/C++ 构建重，且 SCIP-clang 已覆盖「SCIP 索引」路线）。
- 对洛书：SCIP 是「符号 + 出现位置 + 引用」索引，**没有原生调用边/CFG/DFG**；调用边可由「引用出现在哪个函数体内」推导，但需要自己写解析器（#29 可评估成本）。

### 2.4 Sourcetrail

- 状态：**已归档（2021 年底停更）**，原作者 README 原文：「This project was archived by the original autors and maintainers of Sourcetrail by the end of 2021.」；许可证 **GPLv3**（Debian RFP 与 Fedora 包元数据均标 GPLv3）。
- 形态：桌面 GUI 源码浏览器（Windows/macOS/Linux 构建），无 headless CLI/API，无法在服务端批量、可复现地产出 CG/CFG/DFG。
- 本机状态：**未安装**（归档 + GUI，无可自动化路径）。
- 结论：不能用于同语料对标，只能引用历史公开材料，且需注明「停更」。

### 2.5 Semgrep

- 版本：**1.188.0**（`pip3 install --user --break-system-packages -i https://pypi.tuna.tsinghua.edu.cn/simple semgrep`）；许可证 **LGPL-2.1**（仓库 LICENSE 首行 `GNU LESSER GENERAL PUBLIC LICENSE Version 2.1`）。
- 能力：C/C++ 支持 tree-sitter 解析；规则驱动匹配；**taint 模式在 OSS 版是函数内（intraprocedural）**，跨函数数据流需 Semgrep Pro/付费或自建组合；**不导出 CG/CFG/DFG 数据**，只输出 findings（JSON/SARIF）。
- 本机状态：**已运行**（demo，见 §3.2）。
- 对洛书：Semgrep 的 def-use/taint 轨迹可作为「规则级」辅助证据，**不能作为 CG/CFG/DFG 基线**；且其规则与语言支持版本绑定，引用需固定规则文件与版本。

### 2.6 补充工具：cscope（C 代码交叉引用/CG）

- 版本 15.9（Ubuntu 包 `cscope_15.9-2_amd64.deb`，经清华镜像下载后 `dpkg -x` 解包，**无需 root**）；许可证 BSD（`cscope.sourceforge.net`）。
- 能力：C（及 lex/yacc）符号交叉引用；`-L -3 <func>` 查「谁调用它」、`-L -2 <func>` 查「它调用谁」、`-L -1` 查定义；**按名字匹配**，C++ 支持很弱（`.cpp` 文件不进索引，实测）。
- 本机状态：**已运行**（rxrpc，见 §3.3）。
- 对洛书：cscope 的边是「名字解析」近似（同名的多处定义会混），无置信度、无 external 占位、无 CFG/DFG；适合做「C 语料上的外部 CG 参照」，需要标注语义与覆盖率口径。

### 2.7 补充工具：cflow（GNU）

- 版本 1.7（`https://ftp.gnu.org/gnu/cflow/cflow-1.7.tar.gz` 下载、`./configure --prefix=/tmp/tools/cflow && make install`）；许可证 GPLv3。
- 能力：C 源码调用树（`main -> ...`），启发式；**把函数名作为参数/表达式出现的地方也当调用**（如 `register_callback(handler_a)` 会把 handler_a 当调用、`g_cb(42)` 会把变量 g_cb 当调用），C++ 解析弱（实测报 `side redefined`）。
- 本机状态：**已运行**（demo，见 §3.4）。
- 对洛书：只能当「粗粒度过一遍」的参考，不足以作为对标基线。

## 3. 实跑数据（至少 2 个工具，全部在 /tmp）

### 3.1 SCIP-clang × demo（C/C++ 混合，4 个 TU）

复现命令（WSL）：

```bash
# 1) 生成编译数据库（demo 的 CMake 支持导出）
cmake -S /mnt/d/code-space/luoshu-code-ds/examples/demo -B /tmp/demo-build \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  -DCMAKE_C_COMPILER=clang-18 -DCMAKE_CXX_COMPILER=clang++-18
# 2) 索引
/tmp/tools/scip-clang --compdb-path=/tmp/demo-build/compile_commands.json \
  --index-output-path=/tmp/demo.scip -j4 --no-progress-report --log-level info
```

- TU 数：**4**（engine.c、main.cpp、shapes.cpp、util.cpp）；耗时 **0.3 s**；峰值 RSS **68,320 KB**；索引 `/tmp/demo.scip` = **215,449 字节**（sha256 `bf3247…55a2`）。
- 输出格式：SCIP protobuf；`strings` 可看到符号（如 `$cxx . . $ maximum(...)`、`$cxx . . $ run_engine(...)`），共 5,400 行可打印串。
- 已知非致命问题：日志提示 `compiler driver at '/usr/bin/clang' does not exist (obtained via /usr/bin/clang-18 -###)`——本机只有 `clang-18`，索引仍成功（4 TU 全部 indexed）。

### 3.2 Semgrep × demo

规则（`/mnt/d/tmp/semgrep-rule.yml`）：一条 taint 规则（source=`maximum($A,$B)`，sink=`global_counter = $X`）+ 一条模式规则（`register_callback($CB)`）。

```bash
~/.local/bin/semgrep --config /mnt/d/tmp/semgrep-rule.yml \
  /mnt/d/code-space/luoshu-code-ds/examples/demo --json --dataflow-traces
```

- 结果：扫 6 个文件、2 条规则、**3 个命中**，耗时 **5.5 s**；`results[0]` main.cpp:15（register_callback(handler_a)）、`results[1]` main.cpp:17（register_callback(handler_b)）、`results[2]` main.cpp:27（taint：maximum → global_counter 赋值）。
- 局限：本次 taint 命中 `dataflow_trace` 为 `false`（source 直接位于 sink 表达式内，无需跨语句追踪）；OSS 版不做跨函数追踪。**没有 CG/CFG/DFG 输出**。

### 3.3 cscope × rxrpc（38 个 .c/.h，纯 C）

```bash
cp -a /mnt/d/code-space/rxrpc /tmp/rxrpc-cscope && cd /tmp/rxrpc-cscope
cscope -b -q *.c *.h          # 建库
cscope -L -1 rxrpc_new_client_call   # 定义
cscope -L -3 rxrpc_new_client_call   # callers
```

- 建库：**0.042 s**；`cscope.out` = **583,099 字节**（sha256 `e063ec…a319`）。
- 查询输出（原样）：
  - 定义：`ar-internal.h:1081` 与 `call_object.c:323`（同名两处 → 名字解析歧义可见）。
  - callers：`af_rxrpc.c:385 rxrpc_kernel_begin_call`、`sendmsg.c:648 rxrpc_new_client_call_for_sendmsg`。
  - `cscope -L -2 rxrpc_send_call_packet` 空结果（该函数名在语料中不存在，说明用 `-2` 前需确认符号名）。
- 产出：callers/callees 交叉引用（**CG 可脚本化**：对每个函数做 `-3` 汇总调用点）。

### 3.4 cflow × demo

```bash
/tmp/tools/cflow/bin/cflow -I include src/engine.c src/util.c src/main.cpp src/shapes.cpp > /tmp/cflow.out
```

- 输出 21 行调用树（`/tmp/cflow.out`，sha256 `8f7e4d…02a9`），如 `main()` → `init_engine()`、`register_callback()`、`run_engine()`…；exit 0。
- 误差实测：把 `handler_a`/`handler_b` 当 main 的直接调用（因为作为实参出现）、把变量 `g_cb()` 当调用、C++ 重定义告警（`side redefined` at shapes.cpp:9/10）。
- 结论：只能作「粗粒度参考」，不能作为洛书对比基线。

### 3.5 CodeQL × demo（截至本卡的证据边界）

- 下载与安装：见 §2.2；`codeql version` 正常。
- 数据库：**创建成功**（4 s，8.4 MB，4 TU），日志 `/tmp/codeql-db.log` 尾部「Successfully created database at /tmp/demo-db」。
- **查询未跑通**：`codeql resolve qlpacks` 无输出；QL 标准库在 GitHub（直连 000），本卡时间盒内未从代理拉取 `github/codeql` 仓库。
## 4. 与洛书 schema 的映射与差异

洛书 v4 的实体/边（`packages/core/src/types.ts` + store 表）与竞品数据逐项对照：

| 洛书概念 | 竞品对应 | 判定 |
|---|---|---|
| Symbol（`usr`、kind 18 种含 Parameter/LocalVariable/Macro、file:line、linkage、mangledName、signature、parentUsr、pointsToSet、typedefChain、fromMacro） | SCIP symbol/occurrence；Joern METHOD/TYPE/PARAM/LOCAL；CodeQL Function/Variable；Semgrep 无 | **部分对齐**：SCIP 有符号+位置+引用；洛书的宏/typedef/签名/fromMacro 是竞品没有或需额外查询的扩展 |
| CallEdge `kind='direct'`（confidence=high） | SCIP 引用（需推导）；cscope callers/callees；Joern CALL；CodeQL Call | **语义近似**：洛书 direct 绑定 mangled usr 与调用点；cscope 名字解析、无类型/重载区分 |
| CallEdge `kind='virtual-cha'`（medium） | Joern CHA/类型层级；CodeQL 需查询；Sourcetrail 有可视化 | **语义不同**：洛书存「所有 CHA 候选边」而非运行时分派；竞品多为「可能调用」的集合，无法一一对齐 |
| CallEdge `kind='indirect-svf'`（low，callSite 远空） | Joern pointsTo/间接调用边（需插件）；CodeQL 无直接对应 | **不可直接对齐**：洛书是基于 SVF 的候选边，自带 pointsToSet；竞品要么没有、要么口径不同 |
| `UnresolvedCall`（位置+reason+confidence） | **无对应**（多数工具静默丢弃或只建模解析成功的调用） | **不可对齐**：这是洛书的差异点/卖点，不能从竞品数据得到 |
| `ParamBinding`（arg_index/formal_index/mapping/arg_expr） | SCIP/Joern 无直接实体；Joern 有参数节点但无实参↔形参表 | **不可对齐**（洛书的 C-02 数据） |
| `points_to` 表（caller/var/field_path/pts_json/unresolved） | Joern 有属性级 pointsTo 查询但非持久化表；CodeQL 无 | **语义不同**：洛书按边/变量存 JSON 集合，竞品是查询结果 |
| `typedefChain`/`signatureInfo`/`fromMacro`/Macro 节点 | Joern/CodeQL 有类型节点；SCIP 只有符号，无宏常量/typedef 链 | **不可对齐**（洛书 C-05 扩展） |
| `data_flows`（C-03 def-use） | CodeQL DataFlow/CFG；Joern DDG；SCIP 无 | **部分对齐**：语义都是「定义→使用」，但洛书是轻量静态数据、无路径敏感/上下文敏感保证 |
| `entry_points`（C-06） | CodeQL 有 source 概念（需写查询）；Joern 无内置 | **语义不同**：洛书用规则+`<external>` 占位，竞品需自写规则 |
| `external-entry` 占位边 | CodeQL 对库函数建模；Joern 有外部方法；cscope/cflow 无 | **不可直接对齐**：洛书的外部调用占位是独立 kind，竞品混在普通调用里或直接缺失 |
| CFG（控制流图） | Joern CFG、CodeQL CFG；SCIP/cscope/cflow/Semgrep 无 | **洛书当前无 CFG**：若要对标 CFG，需要先用 Joern/CodeQL，而本机两者查询/构建成本高 |
| 多语言 | 洛书只 C/C++；Joern 多语言；CodeQL 多语言；SCIP 多语言；cscope/cflow 只 C | 对齐口径必须限定 C/C++，否则数字不可比 |
| 构建输入 | 洛书需 compile_commands 或推断；SCIP/CodeQL 需 compile_commands；cscope/cflow 不需要 | 对标时要统一是否允许「无构建信息」模式 |

差异清单（可直接用于 #29 的「不可比」说明）：

1. **解析率分母不可互换**：洛书/SVF 的 2449 是 SVF 侧间接调用点数；cscope/cflow 的「边」是名字解析的调用文本，二者不能放在同一分母。
2. **虚拟/间接边语义不同**：洛书 virtual-cha=候选集、indirect-svf=SVF 候选；Joern/CodeQL 的「调用」是单一目标或需查询展开，不能一一对应。
3. **external 占位**：洛书 external-entry 是显式边；SCIP 只有符号引用、cscope/cflow 没有概念，跨工具比较时要么剔除、要么单列。
4. **unresolved/未解析清单**：只有洛书有持久化的 unresolved_calls；竞品没有等价数据，不能用「竞品没报错 = 全解析」。
5. **宏/typedef/签名/fromMacro**：洛书 C-05 扩展在竞品里要么没有（SCIP）、要么需要额外查询（CodeQL/Joern）。
6. **置信度**：只有洛书对边标 high/medium/low；竞品无置信度，比较「准确率」时要说明标准。
7. **多语言规模**：Joern/CodeQL 的多语言数字不能直接引用到 C/C++ 结论上。
8. **版本漂移**：Joern/CodeQL 的 query 行为随版本变化，引用时必须固定版本号 + 语料快照（rxrpc 版本/commit）。

## 5. 结论与对 #28/#29 的方法建议

### 5.1 可直接用于「同一语料上的对标」

- **SCIP-clang**：对 C/C++ 语料（需 compile_commands）产出符号/引用索引；适合做「符号覆盖、定义/引用数量、位置准确性」层面的对标。若要 CG 边，需要 #29 另写「引用→所在函数」的推导脚本并声明口径。
- **cscope**：纯 C 语料上产出 callers/callees 交叉引用；建议在 rxrpc 上跑「对每个函数 `-L -3` 收集调用点」形成边表，标注「按名字解析、C only、无置信度」。
- **Semgrep**：只适合作为「规则命中数」的辅助数字（例如某 CWE 规则在 demo/rxrpc 的命中），**不能**用于 CG/CFG/DFG 的准确率/召回率对比。
- **CodeQL**：本机只能「建数据库」；要出查询结果必须解决 query pack（github/codeql 仓库或 GitHub 网络），当前环境不具备，因此**在 #29 中不要把它列为可复现基线**，除非先解决网络/体积。
- **cflow**：只作为「粗检」辅助，不进入对标表。

### 5.2 只能引用公开数字

- **Joern**：本机可下载（1.84 GB）但未运行；#28 报告中的 Joern 数字必须注明来源（论文/文档/版本）与「本机未复现」。
- **CodeQL 分析结果**：本机未能跑出查询（query pack 缺失）；#28 引用 CodeQL 数据时必须注明「未在本环境复现」。
- **Sourcetrail**：2021 年停更、GUI 工具，无自动化数据；只能引用历史材料并注明停更。

### 5.3 对 #29 的具体建议（可操作）

1. **主基线**：洛书 vs 编译期真值（clang AST / SVF 输出）——#29 自己构造的 ground truth 仍是主口径；竞品只作为外部参照，不替换主口径。
2. **外部 CG 参照**：在 rxrpc 上跑 cscope（0.042s 建库，命令见 §3.3），用 `-L -3` 对**同一批函数**（例如 af_rxrpc.c/call_object.c/sendmsg.c 里的 20 个函数）收集调用点，得到「caller→callee 文本边」，与洛书 direct/virtual-cha/indirect-svf 分别对照；对照时**只看 direct 名字解析层面的重合与差异**，不要拿它算洛书的解析率。
3. **符号级对照**：SCIP 索引（0.3s/215 KB）用于「洛书 symbols 的 kind/位置/覆盖」对照；宏/typedef/签名/fromMacro 不在 SCIP 中，需在报告里标注「洛书独有」。
4. **Semgrep**：如果报告需要「漏洞规则命中」维度，可固定 `semgrep --config` 规则文件与版本，输出 JSON 作为辅助证据；不要写进 CG/CFG/DFG 表。
5. **Joern/CodeQL**：若未来要跑，先解决（a）GitHub 资产经代理下载（Joern 1.84 GB、JDK 21）、（b）CodeQL query pack（github/codeql 仓库或镜像）；并把版本/查询 pack 版本写进报告。否则只在「公开数字」一节引用。
6. **成本提示**：本卡实测下载速度约 1.3 MB/s，414 MB 的 CodeQL 约 5.5 分钟、1.84 GB 的 Joern 约 24 分钟；#29 若要做本地竞品基线，需预留 ≥40 分钟网络时间 + 环境准备。

## 6. 附录

### 附录 A：探测命令（节选）

```bash
wsl -d Ubuntu -e bash -lc "for t in joern codeql scip-clang semgrep cscope cflow java clang-18; do command -v $t; done"
curl -s -o /dev/null -w '%{http_code}\n' https://github.com https://api.github.com https://gh-proxy.com
sudo -n true && echo SUDO_OK || echo SUDO_NO
```

### 附录 B：关键文件与哈希（sha256）

| 文件 | 大小 | sha256 |
|---|---|---|
| `/tmp/tools/scip-clang`（scip-clang 0.4.3） | 149,130,288 | `53921e32f4ac7f9aa2f333769fb8b3f694a1a4f7228a4ff0f92c4ce9019b55a2` |
| `/tmp/demo.scip`（demo SCIP 索引） | 215,449 | `bf324767241f9cb705744c3e3b40a8ab6333b568690585413c7bda2850330b56` |
| `/tmp/rxrpc-cscope/cscope.out` | 583,099 | `e063ec1e9160db19854285cd8b47c9ca18b1dfa029141493fffdbb47f328a319` |
| `/tmp/cflow.out` | 21 行 | `8f7e4d10783a27bbb463014e75caf76ae357a09a3f367332e9913454df0002a9` |
| `/tmp/tools/codeql/codeql-linux64.zip` | 418,527,319 | `6c79af6d18c48f23a05fc11810f35061a70134b9e143dd40d8e563703af1525a` |
| `/tmp/semgrep.json`（3 findings） | 见文件 | 未单独哈希（可用命令复跑） |
| `/tmp/tools/codeql/codeql` 目录（解包后） | 见目录 | 版本 2.27.6 |

### 附录 C：许可证与可访问性链接（访问日期 2026-12-04）

- Joern：<https://github.com/joernio/joern>（Apache-2.0；README 要求 JDK 21）
- CodeQL CLI：<https://github.com/github/codeql-cli-binaries>（GitHub CodeQL Terms and Conditions；开源代码库免费、商业需 Enterprise）
- SCIP-clang：<https://github.com/sourcegraph/scip-clang>（Apache-2.0）
- Glean：<https://github.com/facebookincubator/Glean>
- Sourcetrail：<https://github.com/CoatiSoftware/Sourcetrail>（GPLv3；2021 年底归档）
- Semgrep：<https://github.com/semgrep/semgrep>（LGPL-2.1）
- cscope：<https://cscope.sourceforge.net/>
- GNU cflow：<https://www.gnu.org/software/cflow/>

### 附录 D：工作区污染检查

- 本卡实验全部在 `/tmp`：`/tmp/tools/{scip-clang,codeql,cscope,cflow}`、`/tmp/demo-build`、`/tmp/demo-src`、`/tmp/demo-codeql`、`/tmp/demo-db`、`/tmp/rxrpc-cscope`、`/tmp/*.json|*.out|*.log`。
- 未改仓库代码；唯一新增为本文档。`git status` 中其他未跟踪文件（`docs/requirements/2027-Q2.md`、`docs/requirements/q2/*.md`、`scripts/bench/q2/`）是 #28/#30/#32 的在途产物，不属于本卡。
- 注：`scripts/check-docs.mjs` 当前不支持 `docs/requirements/q2/` 专题子目录（#34 负责扩展），因此本文件在 #34 落地前可能被 `pnpm docs:check` 判 D1/A2；本卡提交只对「工具核验文档」负责。
