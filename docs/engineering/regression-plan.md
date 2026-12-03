---
title: 洛书分层回归体系：测试边界、可执行入口与门禁
status: draft
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-03
scope: 六层回归的边界与依赖、每层必测清单与判据、scripts/regression/run.mjs 入口、失败注入自检与当前基线
related: [engineering/doc-taxonomy.md, requirements/2027-Q1.md]
supersedes: null
superseded_by: null
---

# 洛书分层回归体系：测试边界、可执行入口与门禁

## 1. 目的与读者

P0 开发（卡 7/8/10）会同时改动解析、持久化、查询与 CLI。任何一个环节回归，单靠人工跑 demo 都难以及时发现。本文定义六层回归的**边界**（每层测什么、不测什么）、**入口**（一条命令按层跑）、**判据**（什么算过）与**依赖**（哪层失败后不必再跑）。

读者：写测试的成员（玄策、青岚）、执行验收的成员（白砚）、接 CI 或全量验证的成员（观澜）。

配套实现：`scripts/regression/run.mjs`。本文第 4 节是它的使用说明，第 6 节是 2026-12-03 的真跑基线，第 7 节是失败注入自检的复现步骤。

## 2. 分层与依赖

六层按依赖关系从小到大排列：

```
core（类型/图/查询，无内部依赖）
  ├─ extractor（clang 解析 → 符号 + 直接调用边）
  └─ store（SQLite 持久化，只依赖 core 类型）
        └─ svf（间接调用，依赖 extractor 产物与 core）
              └─ cli（命令入口，依赖以上全部）
                    └─ e2e（examples/demo 建图 + 查询冒烟，走完整链路）
```

执行顺序固定为 **core → extractor → store → svf → cli → e2e**：core 是其他层的地基，先跑它能让底层数据结构错误在最早处暴露；e2e 依赖全部下层，放最后。

**依赖规则**：`--layer all` 时任一层失败立即停止，排在后面的层不运行，因此失败报告里的层名就是根因所在层（不会有「上层报错掩盖下层」）。单层模式（`--layer core`）只跑该层，供排查时反复执行；单层通过不代表整体通过。

## 3. 六层定义

每层写清四件事：被测产物、必测清单、运行命令、通过判据与失败处理。测试文件位置统一约定为 `packages/<包>/test/**/*.test.ts`（run.mjs 同时扫描 `packages/<包>/src` 下的 `*.test.ts`，兼容两种放法）。

### 3.1 core 查询层

- **被测产物**：`packages/core/src/types.ts`（类型契约）、`graph.ts`（符号/边索引与消歧）、`query.ts`（callees/callers/chain/reach 与统计），纯 TypeScript，无外部依赖。
- **必测清单**：
  1. `resolveFunction` 按函数名、全限定名、USR 三种方式解析，同名重载的消歧行为固定；
  2. `callees`/`callers` 的 `edgeKinds` 过滤、`--system`（含外部符号）、`--same-tu`（只看同文件）聚合结果正确；
  3. `chain` 的多路径、`maxDepth`/`limit` 截断与环安全；
  4. `reach` 的可达集合与边数；
  5. 空图、单符号图、重复边输入不崩溃；
  6. 输出排序稳定（同一输入两次结果一致）。
- **运行命令**：`node scripts/regression/run.mjs --layer core`；排查单个文件用 `node --import tsx --test <文件>`。
- **通过判据**：用例数 > 0、TAP 报告 `# fail 0`、进程退出码 0。当前基线为 0 用例（EMPTY，见第 6 节），由卡 8 补齐后该判据才真正生效。
- **失败处理**：立即停止，不跑 store/svf/cli/e2e；先按单文件复跑缩小范围。

### 3.2 extractor 解析层

- **被测产物**：`packages/clang/src/` 的驱动、`compile_commands.json` 解析、AST 抽取（含 native 抽取器 `packages/clang/native/luoshu-extract`），以及卡 7 新增的未解析调用点（C-01）与实参↔形参绑定（C-02）产物。
- **必测清单**：
  1. 语法错误 / 缺头文件的翻译单元记为 `parse-error`，有 note，不中断其他 TU；
  2. 函数、变量、参数、类型、typedef、模板实例的符号发现（名称、USR、父符号归属）；
  3. 直接调用边带调用点 `file:line:col`，重载与模板调用不串线；
  4. C-01：解析不了的调用点不静默丢弃，记录位置、原因分类、置信度；
  5. C-02：直接调用的实参表达式与形参按位置对应，符号带所属作用域/父符号；
  6. 编译参数来源（compile_commands.json 与启发式发现）切换、`--headers`、多 TU 合并（同 USR 定义优先）。
- **运行命令**：`node scripts/regression/run.mjs --layer extractor`（扫描 `packages/clang` 与 `packages/extractor`）。
- **通过判据**：用例数 > 0、`# fail 0`、退出码 0；夹具只用仓库内 `examples/demo` 或临时目录，不依赖本机绝对路径与预置图谱。
- **失败处理**：停止，不跑 store/svf/cli/e2e。若失败原因是环境缺失（clang 或抽取器未构建），按第 4.4 节记为 SKIP 并在输出里给出原因，不得静默通过。

### 3.3 store 持久化层

- **被测产物**：`packages/store/src/store.ts`（SQLite schema、`save`/`load`、`projectPaths`）。
- **必测清单**：
  1. 建库→`save`→`load` 往返后符号/边/元数据一致（`edgeStats` 分 kind 计数）；
  2. 空图、只有符号没有边、重复 `save` 覆盖旧库；
  3. 写入中途失败时事务回滚，不留半写状态；
  4. 损坏库 / 非本工具库的报错明确；
  5. 卡 7 的 schema 迁移：旧版本图谱打开时给出迁移提示或只读降级，现有查询命令不崩溃。
- **运行命令**：`node scripts/regression/run.mjs --layer store`。
- **通过判据**：同上；每个用例自建临时库，不依赖仓库内 `examples/demo/.luoshu/` 的现有图谱。
- **失败处理**：停止，不跑 svf/cli/e2e（CLI 全部查询依赖 store 读取）。

### 3.4 svf 间接调用层

- **被测产物**：`packages/svf/src/index.ts`（`runSvfAnalysis`、`mapEdges` 与桥接调用）。
- **必测清单**：
  1. 无 SVF 二进制/桥接产物时返回空边集合且不抛异常（降级路径）；
  2. 间接边映射：按 mangled 名匹配 USR，失败时不误挂到同名重载函数；
  3. 间接边没有调用点（`file:''`、`line:0`）时的表示方式固定，下游可识别；
  4. `caller === callee` 的自环被丢弃；
  5. 与 AST 直接边合并时去重策略明确（卡 7 补齐）。
- **运行命令**：`node scripts/regression/run.mjs --layer svf`。
- **通过判据**：单元测试退出码 0、`# fail 0`。需要真实 SVF 运行的验证不放在本层：无工具链时记 SKIP（不作为失败），真链路结果由卡 10/11 的 rxrpc 基线负责。
- **失败处理**：停止，不跑 cli/e2e。

### 3.5 cli 集成层

- **被测产物**：`packages/cli/src/main.ts` 与 `commands/`（index/query/toolchain/load）。
- **必测清单**：
  1. 退出码约定：成功 0、参数错误 2、运行时错误 1，未知命令在 stderr 提示并返回 2；
  2. 参数位置解析：`<project>` 放在 flag 之前与之后的差异有测试固定（当前实现取第一个非 flag 位置参数）；
  3. 图谱不存在时的错误提示可读（「未找到图谱…请先运行 luoshu index」）；
  4. 卡 8 的 `--json` / `--ndjson`：stdout 只含数据可被解析，诊断走 stderr，人类可读输出不变。
- **运行命令**：`node scripts/regression/run.mjs --layer cli`。除 `packages/cli` 下测试外，固定执行 2 个冒烟步骤：`pnpm cli help`（期望退出码 0 且打印「用法:」）、`pnpm cli nonsense`（期望退出码 2 且 stderr 含「未知命令」）。
- **通过判据**：单元测试（若有）全过；两个冒烟判据同时满足。
- **失败处理**：停止，不跑 e2e（e2e 只通过 CLI 驱动）。

### 3.6 e2e 全链路层

- **被测产物**：`examples/demo`（C/C++ 混合语料：模板、重载、虚函数、函数指针回调、宏、变量定义），覆盖 index → store → query 的完整链路。
- **步骤**（run.mjs 自动执行）：
  1. 把 `examples/demo` 的 `CMakeLists.txt`、`include/`、`src/` 复制到 `/tmp/luoshu-regression-e2e-*`，不带仓库里已有的 `.luoshu/`；
  2. `pnpm cli index <临时目录>`，要求生成 `.luoshu/default.graph.db`；
  3. `pnpm cli stats <临时目录>`，输出须含「符号总数:」与「调用边:」；
  4. `pnpm cli symbols <临时目录> --kind function --limit 5`，输出须含 `main`；
  5. `pnpm cli callees <临时目录> main`，输出须含 `init_engine`；
  6. `pnpm cli callers <临时目录> init_engine`，输出须含 `main`。
- **运行命令**：`node scripts/regression/run.mjs --layer e2e`。
- **通过判据**：6 步全部退出码 0 且满足上列输出判据。成功时临时目录自动删除；失败时保留并打印路径，供人工复跑。
- **失败处理**：停止。e2e 失败通常意味着下层已坏；先按第 6 节基线数字对比（demo 基线：60 符号、24 条边），再回到对应层。

## 4. 可执行入口 `scripts/regression/run.mjs`

### 4.1 用法

```bash
# 单层（排查用）
node scripts/regression/run.mjs --layer core
node scripts/regression/run.mjs --layer e2e

# 全部层，按依赖顺序，失败即停
node scripts/regression/run.mjs --layer all

# 不给 --layer 时等价于 --layer all
node scripts/regression/run.mjs
```

在 WSL 的仓库根目录运行（Windows 侧无 node_modules；环境要求见第 6 节）。脚本只依赖 Node 内置模块与仓库已有 devDependency（tsx），不新增依赖。

### 4.2 输出与退出码

每个层输出一行：

```
[regression] layer=<层> status=PASS|FAIL|EMPTY tests=<用例数> time=<毫秒>ms note="<备注>"
```

全部结束输出汇总：`[regression] 结果：PASS|FAIL 层=<n> EMPTY=<n> 总耗时=<ms>ms`。

退出码：`0` 全部通过（EMPTY 不判失败）；`1` 任一层失败；`2` 参数错误（未知层、未知参数）。

失败时额外打印：失败层、步骤名、完整命令、原因、退出码/超时、失败用例名（若有），以及该命令输出的末尾 30 行。随后打印 `[regression] 已停止：<层> 失败，未运行 <后续层>`，不再执行后续层。

### 4.3 测试发现与用例统计

- 每层扫描 `packages/<包>/test/**` 与 `packages/<包>/src/**`，取 `*.test.ts`、`*.test.mts`、`*.test.js`、`*.test.mjs`，跳过 `node_modules`、`dist`、`.git`；按路径排序保证顺序稳定。
- 测试通过 `node --import tsx --test --test-reporter=tap <文件列表>` 执行，用 TAP 的 `# tests` / `# pass` / `# fail` 统计用例数；失败用例名从 `not ok N - 名称` 提取。

### 4.4 EMPTY 与 SKIP 的语义

- **EMPTY**：该层既没有测试文件、也没有冒烟步骤（当前 core/extractor/store/svf 即如此）。计为「无测试」，不算失败，但汇总里 `EMPTY=<n>` 必须显式可见；note 写明由哪张卡补齐。
- 有冒烟步骤但没有单元测试的层（当前 cli）状态为 PASS/FAIL，note 注明「无单元测试…；已跑 N 个冒烟步骤」，避免把「没测试」误读为「测过了」。
- **SKIP**：环境缺失（如无 SVF 工具链）导致必须跳过的步骤，在 note 写明原因；不能伪装成 PASS。当前入口对 svf 未内置 SKIP 分支（该层尚无测试），卡 7 落地时一并补。

### 4.5 超时与临时目录

- 每层单元测试 10 分钟超时；e2e 的 index 5 分钟，其余查询各 2 分钟。超时按失败处理，原因写「被信号终止」。
- e2e 只在系统临时目录建图，成功后删除，保证仓库内 `examples/demo/.luoshu/` 不被改写；失败保留临时目录供复跑。

## 5. 与既有 test/typecheck 的关系

本卡不改现有语义：

- `pnpm test` 仍是 `tsx --test packages/core/test/*.test.ts`（当前 0 用例空跑、退出码 0）；
- `pnpm typecheck` 仍是 `tsc --noEmit -p packages/cli/tsconfig.json`；
- 本卡只新增 `scripts/regression/` 与本文，未改 `package.json`。

建议的门禁命令（本地或后续 CI）：

```bash
pnpm typecheck && node scripts/regression/run.mjs --layer all
```

若要把回归入口固化进 `package.json`（如新增 `"regression": "node scripts/regression/run.mjs"`），需要 PMO 另开卡；本卡已把该需求写入第 9 节 Q-4。

## 6. 基线（2026-12-03 真跑）

环境：WSL Ubuntu 24.04.2 LTS，Node v22.17.0，pnpm 10.34.9，仓库 HEAD `95d31e5`。下表是 2026-12-03 20:29 的一次 `--layer all` 实测；20:09 首跑时卡 7 的测试尚未合入，extractor/store/svf 记为 EMPTY，合入后已变为 PASS（变化过程见本节说明 2）。

| 层 | 单元测试文件 | 用例数 | 步骤 | 耗时 | 状态 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| core | 0 | 0 | 0 | 6 ms | EMPTY | 卡 8 补 R-02 查询层测试 |
| extractor | 1 | 5 | 0 | 804 ms | PASS | 卡 7 的 C-01/C-02 解析层测试 |
| store | 1 | 3 | 0 | 601 ms | PASS | 卡 7 的 schema/写入/读取/迁移测试 |
| svf | 1 | 3 | 0 | 574 ms | PASS | 卡 7 的间接调用点测试 |
| cli | 1 | 15 | 2 个冒烟 | 10373 ms | PASS | 卡 8 的 JSON/NDJSON 测试 + help/未知命令冒烟 |
| e2e | 0 | 0 | 6 步 | 4746 ms | PASS | index→stats→symbols→callees→callers 均通过 |
| all | 4 | 26 | 8 步 | 17104 ms | PASS（EMPTY=1） | 六层顺序执行，无失败 |

附带：2026-12-03 20:30 `pnpm typecheck` 退出码 0、`pnpm test` 26 用例全过（`# pass 26 / # fail 0`）。20:10 前后卡 7/8 的在途改动（`packages/core/src/types.ts` 新增 `confidence`、`unresolvedCalls`、`paramBindings` 等必填字段而 clang/svf/cli 尚未同步）曾使工作区 typecheck 短时失败，合入后已恢复，与本卡产物无关。

注意：本基线是在 HEAD `95d31e5` 加上卡 7/8 当时在途改动的工作区上跑出的；这些改动会改变测试文件、CLI 输出乃至层内用例数。重跑时以实际输出为准，本表只用于对照量级与状态语义。

说明：

1. **本表是快照，不是承诺**。卡 7/8 合入测试后，core/extractor/store/svf/cli 的用例数会从 0 变为 >0，状态从 EMPTY/「仅冒烟」变为 PASS；届时重跑 `--layer all` 并更新本表。基线数字用于：判断「0 用例」是缺测试而不是测试被跳过；对比 e2e 的 demo 规模（20:29 卡 7 重新索引后 69 符号、26 条边；20:16 为 60 符号、24 条边）是否变化。
2. **入口会自动发现新测试，无需改动**。20:16 卡 8 的 CLI 测试文件进入工作区，cli 层自动从 EMPTY 变为 `PASS tests=15`；20:29 卡 7 的 extractor/store/svf 测试进入，三层自动变为 `PASS tests=5/3/3`。这正是层内用例数随卡推进而变化的原因。
3. 耗时是单次运行的层级墙钟时间（含 node/tsx 启动），只用于量级对比，不作性能指标。
4. e2e 在临时目录建图，仓库内 `.luoshu/` 未被改写（20:16 复测：`examples/demo/.luoshu/default.graph.db` 运行前后 md5 一致）。

## 7. 失败注入自检（验收复核用）

门禁必须能拦住真实的失败，而不只是「跑完打印 PASS」。复现步骤：

```bash
cd <仓库根>
mkdir -p packages/core/test
cat > packages/core/test/zz-gate-selfcheck.test.ts <<'EOF'
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('故意失败：验证分层回归门禁', () => {
  assert.equal(1, 2, 'forced failure for gate self-check');
});
EOF

node scripts/regression/run.mjs --layer core
echo "EXIT=$?"          # 期望 1
node scripts/regression/run.mjs --layer all
echo "EXIT_ALL=$?"      # 期望 1，且停在 core，不出现 extractor 及之后层

rm -rf packages/core/test   # 复原（若该目录此前不存在）
```

实际输出（2026-12-03 20:10 实测）关键行：

```
[regression] FAIL layer=core step=unit-tests（命令：node --import tsx --test --test-reporter=tap .../packages/core/test/zz-gate-selfcheck.test.ts）原因：退出码 1，耗时 420ms
[regression] 失败用例：
  - 故意失败：验证分层回归门禁
[regression] layer=core status=FAIL tests=1 time=432ms
[regression] 已停止：core 失败，单层运行，无后续层
EXIT=1
```

`--layer all` 同样在 core 处停止，汇总为 FAIL 且后续层不出现。这证明：失败时非零退出、打印失败层与原因、满足「下层失败不跑上层」。

注意：不要把自检文件留在仓库里；它只用于验证门禁，跑完即删，`git status` 不应出现 `packages/core/test/`。

## 8. 后续补测与卡对应

| 层 | 补齐卡 | 补齐内容 |
| --- | --- | --- |
| core | 卡 8 | `--json`/`--ndjson` 下的查询语义、字段稳定性、空值表示 |
| extractor | 卡 7 | C-01 未解析调用点与置信度、C-02 实参↔形参绑定、符号父作用域 |
| store | 卡 7 | schema 迁移、旧库打开提示/只读降级、写入回滚 |
| svf | 卡 7 | 间接边合并去重、置信度字段、无工具链降级 |
| cli | 卡 8 | 退出码 0/2/1、JSON/NDJSON 输出、人类可读输出不变 |
| e2e | 卡 10/11 | rxrpc 全量语料上的最终验证（本层只跑 demo 冒烟，不承担大语料） |

命名差异说明：卡 7 的写作用域写的是 `packages/extractor/`，但仓库现有解析包是 `packages/clang/`（无 `extractor` 目录）。入口对两个路径都扫描：若卡 7 新建 `packages/extractor`，其测试自动纳入 extractor 层，无需改入口；若测试写在 `packages/clang/test`，同样会被扫到。是否需要把包改名，留给卡 7 与 PMO 决定。

## 9. 待决问题（≤5 条，各带推荐答案）

**Q-1 无测试的层是否应让门禁失败？**
选项：A. EMPTY 记为失败，逼迫尽快补测；B. EMPTY 记为通过但汇总显式报数，由验收人核对；C. 用白名单允许指定层为空。
推荐 **B**：当前 P0 前夕六层里四层为空，记失败会让门禁天天红、失去信号意义；但「EMPTY=4」必须在输出与验收说明里可见，且卡 7/8 验收后应降为 0。白名单（C）会在无人察觉时扩大，不建议。

**Q-2 svf 层在无 SVF 工具链的机器上怎么算？**
选项：A. 判失败；B. 该层记 SKIP（非失败）并在汇总写明原因；C. 跳过整个 svf 层。
推荐 **B**：SVF 源码与桥接产物本就不入库（`.dev/svf/` 被忽略），CI 上必然缺失；单元测试（不依赖二进制）必须跑，依赖二进制的步骤记 SKIP。真实间接调用质量由卡 10/11 在装了工具链的机器上验证。

**Q-3 测试目录约定是否强制 `packages/<包>/test/`？**
选项：A. 强制；B. 同时接受 `src/**/*.test.ts`。
推荐 **B**（入口现已这样实现）：库测试放 `test/`，需要与源码同置的测试放 `src/`，避免为了目录规范搬动测试；但同一包内不要两种混用。

**Q-4 是否在 `package.json` 增加 `regression` 入口？**
推荐：加，命令 `"regression": "node scripts/regression/run.mjs"`。但本卡写作用域不含 `package.json`，建议 PMO 补一张一行卡（或与卡 8 的 CLI 脚本改动合并）。

**Q-5 失败退出码与 CLI 现有约定（0/2/1）是否保持一致？**
推荐：保持 0 成功、1 失败、2 参数错误，与 `packages/cli/src/main.ts` 一致，便于流水线统一判断。

## 10. 变更记录

- 2026-12-03 v0.1（draft）：初版。六层边界、run.mjs 入口、真跑基线、失败注入自检；等待白砚验收。
