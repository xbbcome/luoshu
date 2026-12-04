---
title: 洛书文档体系与目录归属规范
status: draft
owner: 承宇（架构）
reviewers: [白砚]
updated: 2026-12-04
scope: docs/ 目录分类、命名、生命周期与迁移方案
related: []
supersedes: null
superseded_by: null
---

# 洛书文档体系与目录归属规范

> 本文件是**提案**：定义 docs/ 的目标目录结构、各类文档的规则与现有文档的迁移方案。
> 本轮**不移动任何现有文件、不改代码**；迁移在 Human 确认后由单独的迁移卡执行（见 §8 D-01）。

## 1. 现状与问题

当前仓库中与文档相关的文件共 7 份（实测行数）：

| 文件 | 行数 | 性质 |
| --- | --- | --- |
| `README.md` | 213 | 英文产品门户（GitHub 首页） |
| `README.zh-CN.md` | 135 | 中文产品门户 |
| `docs/design.md` | 217 | 系统设计方案（目标、选型、架构、数据模型、流水线、路线） |
| `docs/usage-guide.md` | 481 | 用户使用手册（命令、限制、排障） |
| `docs/validation-rxrpc.md` | 80 | rxrpc 语料验证报告（一次性证据） |
| `docs/compare-codegraph.md` | 132 | 与 codegraph 1.6.7 的对比报告（一次性证据） |
| `docs/requirements/2027-Q1.md` | 688 | 2027 Q1 需求清单（已验收） |

问题（均可对照上表核实）：

1. **用途混放**：`docs/` 下一层平铺「设计、手册、验证报告、对比报告」四类文档，读者无法按目的找到入口；`requirements/` 是唯一有子目录的类别。
2. **无索引**：没有 `docs/README.md`，新读者只能从根 README 的 4 条链接进入，新增文档无处登记。
3. **无状态**：7 份文档都没有 `状态 / 负责人 / 更新时间 / 评审人` 等元信息，无法区分「草稿」与「已生效」，也没有过期与归档规则。
4. **引用靠散落文本**：需改动的引用共 46 行（含 4 行目录树注释/相对链接，§6.3 逐行列出），其中 `docs/requirements/2027-Q1.md` 占 33 行；路径一旦迁移，这些引用会变成死链。
5. **将新增文档无处安放**：已验收的 Q1 需求文档规划了 `docs/data-schema.md`、`docs/entry-rules.md`、`docs/benchmarks.md`（2027-Q1.md 第 209、320、342、382 行），按现状会继续平铺在 `docs/` 根下，问题会放大。

## 2. 分类原则

按**读者要解决的问题**分，而不是按撰写时间或作者分：

| 读者问题 | 归类 | 一句话 |
| --- | --- | --- |
| 要做什么、做到什么程度算完成？ | 需求 | 目标与验收标准 |
| 系统怎么设计、为什么这么设计？ | 设计 | 整体/模块级设计 |
| 这个工具怎么用？ | 指南 | 面向使用者的操作说明 |
| 做完了吗？证据是什么？ | 交付 | 验证、对比、发布记录 |
| 某个专题的取舍与契约是什么？ | 架构主题 | 单问题一份的决策记录 |
| 团队协作流程怎么走？ | 工程规范 | 流程、模板、目录规范 |

去重原则：**能复用既有文档就不新建**。一份文档只属于一个类别；数据模型、入口规则、评测口径等专题从设计中拆出时，放「架构主题」而不是复制进设计文档。

## 3. 目标目录树

```
luoshu-code-ds/
├── README.md                      # 英文产品门户（根，不移动）
├── README.zh-CN.md                # 中文产品门户（根，不移动）
└── docs/
    ├── README.md                  # 文档索引（新增，唯一入口）
    ├── requirements/              # 需求
    │   └── 2027-Q1.md             # 季度需求清单（现有，原地不动）
    ├── design/                    # 设计
    │   └── system-design.md       # ← docs/design.md
    ├── guides/                    # 指南
    │   └── usage-guide.md         # ← docs/usage-guide.md
    ├── delivery/                  # 交付与证据
    │   ├── validation/
    │   │   └── rxrpc.md           # ← docs/validation-rxrpc.md
    │   ├── comparison/
    │   │   └── codegraph-1.6.7.md # ← docs/compare-codegraph.md
    │   ├── release/               # 发布说明（预留，当前为空）
    │   └── archive/               # 被取代的交付文档（预留，当前为空）
    ├── architecture/              # 架构主题（预留，新文档放入）
    │   └── doc-taxonomy.md 的同类：data-schema.md / entry-rules.md / benchmarks.md
    └── engineering/               # 工程规范与模板
        ├── doc-taxonomy.md        # 本文件
        └── templates/             # 模板（后续模板卡新增）
```

说明：

- `guides/` 是「等类别」中新增的一类：`usage-guide.md` 既不是设计也不是交付，并入任一类都会让读者找错地方。
- `delivery/archive/` 与 `delivery/release/` 当前为空目录，由迁移卡创建（空目录需 `.gitkeep` 或等首份文档出现时再建；迁移卡按「出现时再建」处理，不在本轮制造空目录）。
- `architecture/` 当前为空，本文件之所以放在 `engineering/` 而不是 `architecture/`：它约束的是团队协作流程（目录、命名、评审、索引），不是某个技术专题的架构决策。

## 4. 各类别规则

### 4.1 速查表

| 类别 | 用途（回答什么问题） | 归属角色（当前负责人） | 命名规则 | 生命周期 | 合规要求 |
| --- | --- | --- | --- | --- | --- |
| `requirements/` | 要做什么、验收标准是什么 | 业务负责人（观澜）撰写；验收（白砚）核对 | 季度清单 `YYYY-QN.md`；临时需求 `YYYY-MM-DD-<slug>.md` | 草稿 → 评审 → 生效 → 到期被下一季度取代（superseded）→ 归档 | 文档头必有 `quarter` 与 `baseline`（基线 git 提交）；每条需求含可度量验收标准；末尾附待拍板问题 |
| `design/` | 系统怎么设计、为什么 | 架构（承宇）撰写；实现负责人评审 | `<subject>.md`，kebab-case，按主题命名，不按日期 | 草稿 → 评审 → 生效 → 实现变更时同提交更新；被新设计取代时 superseded | 文档头填 `code`（对应实现路径 glob）；须含失败路径与已知限制；设计变更与代码变更同一提交或同一卡 |
| `guides/` | 怎么使用 | 使用者体验负责人（知微）撰写；执行（青岚）复核示例 | `<topic>.md`，读者导向名 | 草稿 → 评审 → 生效 → 随 CLI/版本变更同步；过期版本 superseded | 文档头填 `cli`（对应 CLI 版本或命令集）；每条命令示例须可复跑；含排障一节 |
| `delivery/validation/` | 做完了吗、证据是什么 | 验收（白砚）产出；架构（承宇）复核口径 | `<corpus>.md`（语料名，如 `rxrpc.md`） | 一次性：发布即生效；被同语料新报告取代时 superseded → 归档 | 文档头填 `corpus`、`commit`（被测代码 sha）、`toolchain`；须含复现命令与原始数字 |
| `delivery/comparison/` | 与外部工具相比如何 | 架构（承宇）产出；验收（白砚）复核 | `<tool>-<version>.md`（如 `codegraph-1.6.7.md`） | 一次性：发布即生效；版本升级后新文档 supersedes 旧文档 | 文档头填 `tool`、`version`、`corpus`、`commit`；须写明对比口径差异 |
| `delivery/release/` | 这个版本给了什么 | 主理人（墨渊）产出 | `v<version>.md` | 随发布生成 → 永久保留 → 归档 | 须关联 tag/commit、变更清单、兼容性说明、已知问题 |
| `architecture/` | 某专题的取舍与契约是什么 | 架构（承宇）撰写；实现负责人评审 | `<topic>.md`，一题一文档 | 草稿 → 评审 → 生效 → 被新决策取代时 superseded | 文档头填 `decides`（本文件裁决的问题）；须给 2–3 方案与取舍；接口/数据契约须可核对 |
| `engineering/` | 团队流程怎么走 | 架构（承宇）撰写；全团队评审 | `<process>.md` | 生效 → 修订（保留修订记录）；停用时 archived | 与模板配套；变更须同步更新 `docs/README.md` 索引 |

### 4.2 生命周期状态定义

本仓库文档统一使用 5 个状态值（写入文档头 `status` 字段与索引表）：

| 状态 | 含义 | 允许谁改 |
| --- | --- | --- |
| `draft` | 草稿，未评审 | 作者 |
| `review` | 已提交评审，等待意见 | 作者（据评审修改） |
| `active` | 已生效，是当前有效口径 | 作者；修改须过评审 |
| `superseded` | 已被新文档取代，保留供追溯 | 仅状态与取代链接可改 |
| `archived` | 过期/停用，移入归档区或标记归档 | 仅状态可改 |

状态流转规则：`draft → review` 由作者发起；`review → active` 须至少 1 名非作者评审人同意（需求与交付类另须验收人白砚确认）；`active → superseded` 必须在 `superseded_by` 字段写明取代文档的路径；被取代的文档不删除，保留在归档区或原位加状态标记。

### 4.3 命名总则

- 文件名用**小写英文 kebab-case**，不含空格、中文、版本号（对比类除外，如 `codegraph-1.6.7.md`）。
- 一文件一主题；不按日期命名（仅临时需求与发布说明例外）。
- 目录名固定为：`requirements`、`design`、`guides`、`delivery`、`architecture`、`engineering`。

## 5. 现有文档映射

逐文件映射（本轮不执行，仅给出目标位置与理由）：

| 现位置 | 行数 | 内容性质 | 目标位置 | 迁移后状态 | 理由 |
| --- | --- | --- | --- | --- | --- |
| `docs/design.md` | 217 | 系统设计：目标、选型、架构、数据模型、流水线、查询引擎、验证策略、实施路线 | `docs/design/system-design.md` | `active` | 整体设计归 `design/`；文件名去掉泛化的 `design`，避免与目录同名；本轮不拆分内容（数据模型等专题若后续拆出，放 `architecture/`） |
| `docs/usage-guide.md` | 481 | 用户手册：安装、命令、限制、排障 | `docs/guides/usage-guide.md` | `active` | 面向使用者的操作文档，归 `guides/`；与设计、交付证据分开，避免读者误入 |
| `docs/validation-rxrpc.md` | 80 | rxrpc 语料的验证证据（规模、召回、精度、间接边限制） | `docs/delivery/validation/rxrpc.md` | `active` | 一次性验证证据归交付类；按语料命名，便于同语料追加新报告 |
| `docs/compare-codegraph.md` | 132 | 与 codegraph 1.6.7 的同语料对比报告 | `docs/delivery/comparison/codegraph-1.6.7.md` | `active` | 外部工具对比属交付证据；文件名带对方版本，避免后续对比版本混淆 |
| `docs/requirements/2027-Q1.md` | 688 | 2027 Q1 需求清单（已验收冻结） | 原位不动 | `active` | 已符合 `requirements/` 命名规则（`YYYY-QN.md`）；已验收，本轮不改内容 |
| `README.md`（根） | 213 | 英文产品门户 | 原位不动 | `active` | GitHub 首页/仓库入口，必须留在根；只更新其内部 4 条文档链接与目录树注释 |
| `README.zh-CN.md`（根） | 135 | 中文产品门户 | 原位不动 | `active` | 中文入口，同上；只更新目录树注释与设计文档链接 |
| `docs/README.md`（新） | — | 文档索引 | `docs/README.md` | `active` | 新增唯一入口；迁移卡创建并写入首批索引行 |
| `docs/engineering/doc-taxonomy.md`（本文件） | — | 文档体系规范 | 原位 | `draft` | 本提案；评审通过后改 `active` |

无遗漏核对：`git ls-files docs README*` 列出的文档类文件 = 上表 7 份 + 本文件；`docs/` 下无其他 `.md`（实测 `find docs -name '*.md'` 返回上表 5 份 + 本文件）。

## 6. 迁移方案（本轮不执行）

> 本轮只写本文件；以下命令与修改清单在迁移卡（§8 D-01）中执行。执行前须 Human 确认 §9 的待决项。

### 6.1 执行前置

```bash
cd /mnt/d/code-space/luoshu-code-ds
git status --short          # 应为空（或仅本文件与迁移卡改动）
git branch backup/pre-doc-taxonomy HEAD   # 迁移前备份分支
```

### 6.2 `git mv` 清单

```bash
mkdir -p docs/design docs/guides docs/delivery/validation docs/delivery/comparison
git mv docs/design.md          docs/design/system-design.md
git mv docs/usage-guide.md     docs/guides/usage-guide.md
git mv docs/validation-rxrpc.md docs/delivery/validation/rxrpc.md
git mv docs/compare-codegraph.md docs/delivery/comparison/codegraph-1.6.7.md
# docs/requirements/2027-Q1.md 原地不动
```

迁移后 `git log --follow docs/design/system-design.md` 可看到完整历史（`git mv` 保留历史）。

### 6.3 链接/引用修复点（实测行号，旧内容 → 新内容）

总计 46 行需要改动（同一行可能含多处）：

| 文件:行 | 旧引用 | 新引用 |
| --- | --- | --- |
| `README.md:147` | `docs/validation-rxrpc.md`、`docs/compare-codegraph.md`（各 1 处） | `docs/delivery/validation/rxrpc.md`、`docs/delivery/comparison/codegraph-1.6.7.md` |
| `README.md:162` | 目录树注释 `docs/ # design, usage guide, validation and comparison reports` | 改为分行列出 `docs/` 下的 `requirements/ design/ guides/ delivery/ architecture/ engineering/` |
| `README.md:206` | `docs/design.md` | `docs/design/system-design.md` |
| `README.md:207` | `docs/usage-guide.md` | `docs/guides/usage-guide.md` |
| `README.md:208` | `docs/validation-rxrpc.md` | `docs/delivery/validation/rxrpc.md` |
| `README.md:209` | `docs/compare-codegraph.md` | `docs/delivery/comparison/codegraph-1.6.7.md` |
| `README.zh-CN.md:101` | 目录树注释 `docs/ # 设计文档` | 改为新的 `docs/` 子目录树 |
| `README.zh-CN.md:131` | `[docs/design.md](docs/design.md)` | `[docs/design/system-design.md](docs/design/system-design.md)` |
| `docs/design.md:191` | 目录树注释 `docs/ # 设计文档` | 改为新的 `docs/` 子目录树（文件自身移动后行号以迁移时为准） |
| `docs/usage-guide.md:456` | 行内 `` `docs/validation-rxrpc.md` `` | `` `docs/delivery/validation/rxrpc.md` `` |
| `docs/usage-guide.md:479` | `[docs/design.md](./design.md)` | `[docs/design/system-design.md](../design/system-design.md)` |
| `docs/usage-guide.md:480` | `[docs/validation-rxrpc.md](./validation-rxrpc.md)` | `[docs/delivery/validation/rxrpc.md](../delivery/validation/rxrpc.md)` |
| `docs/usage-guide.md:481` | `[README.md](../README.md)` | `[README.md](../../README.md)` |
| `docs/requirements/2027-Q1.md` 33 行（7、41、42、51、55、73、95、119、120、121、158、160、163、164、165、166、191、192、193、216、238、261、262、285、336、378、541、558、559、560、561、562、563） | `docs/design.md`（6 行）、`design.md`（15 行，含无 `docs/` 前缀的行 163/165/166/216/238/261/541）、`usage-guide.md`（4 行，均为 `docs/` 前缀：7、119、285、561）、`validation-rxrpc.md`（9 行）、`compare-codegraph.md`（8 行） | 按以下 4 条规则批量替换，随后逐段复核 `git diff`：① `docs/design.md` → `docs/design/system-design.md`；② 裸 `design.md` → `design/system-design.md`；③ `validation-rxrpc.md` → `delivery/validation/rxrpc.md`（无 `docs/` 前缀时保持无前缀，或补全为 `docs/` 前缀）；④ `compare-codegraph.md` → `delivery/comparison/codegraph-1.6.7.md`；⑤ `docs/usage-guide.md` → `docs/guides/usage-guide.md`、裸 `usage-guide.md` → `guides/usage-guide.md`（第 7、119、285、561 行共 4 行） |

注意三点：

- `2027-Q1.md` 是已验收文档，本次只做**路径字符串替换**，不改内容与行号引用里的 `:68-118` 这类行号（文件内行号未变，引用仍有效）。
- 替换顺序：**先带 `docs/` 前缀的路径，再替换裸文件名**；裸文件名按词边界替换（前面不得紧跟 `/`、字母、数字、`.`、`_`、`-`），否则 `system-design.md` 会被二次替换成 `system-design/system-design.md`。已在 /tmp 副本上按此顺序预演：§6.4 ①② 均为 0 命中，故意留一处旧路径时两条检查都能捕获（2026-12-03 实测）。
- 正文里的自然语言简称（如 `usage-guide`「已知限制」，`2027-Q1.md:262`）**不改**，避免把普通文字改成路径。

### 6.4 迁移后校验命令

```bash
# ① 旧路径字符串应为 0（排除本规范自身：§5 映射表与 §6.3 修复表按设计保留旧路径文本）
grep -rn --include='*.md' -E 'docs/(design|usage-guide|validation-rxrpc|compare-codegraph)\.md' . | grep -v node_modules | grep -v '.dev/svf' | grep -v '^./docs/engineering/doc-taxonomy.md'
# ①b 裸引用（无 docs/ 或新目录前缀）应为 0：2027-Q1.md 有 12 行只写裸文件名
grep -rnE --include='*.md' '(^|[^/A-Za-z0-9_.-])(design|usage-guide|validation-rxrpc|compare-codegraph)\.md' docs README.md README.zh-CN.md | grep -v 'docs/engineering/doc-taxonomy.md'
# ② 新的相对链接目标文件应存在（逐条检出即可）
grep -rno --include='*.md' -E '\]\([^)]*\.md[^)]*\)' . | grep -v node_modules | grep -v '.dev/svf'   # 人工核对或脚本解析
# ③ 目录结构核对
find docs -type f -name '*.md' | sort
# ④ 历史保留
git log --follow --oneline docs/design/system-design.md | head
```

### 6.5 回滚方式

| 场景 | 操作 |
| --- | --- |
| 迁移提交尚未推送 | `git reset --hard backup/pre-doc-taxonomy` |
| 迁移提交已推送 | `git revert --no-edit <迁移提交 sha>`（或恢复旧路径后再次提交） |
| 只回滚部分文件 | 按 §6.2 反向 `git mv`，并按 §6.3 表逐行还原引用 |

迁移应以**单个提交**完成（文件移动 + 引用修复 + 索引），提交信息建议：`docs: 按文档体系规范迁移 docs/ 目录`。这样回滚边界清晰。

## 7. 合规机制

### 7.1 文档头元数据字段（front-matter）

所有文档以 YAML front-matter 开头（本文件已示范）：

```yaml
---
title: 文档标题（与文件名一致的主题描述）
status: draft        # draft | review | active | superseded | archived
owner: 角色（姓名）   # 唯一负责人
reviewers: [评审人]   # 至少 1 人；需求/交付类含验收人白砚
updated: YYYY-MM-DD  # 最后实质修改日期
scope: 本文覆盖范围    # 一句话
related: [路径, ...]  # 相关文档/代码/线程引用
supersedes: null     # 本文件取代的旧文档路径（方向：新 → 旧）；无则 null
superseded_by: null  # 取代本文件的文档路径（方向：旧 → 新）；status=superseded 时必填
---
```

各类别附加字段：

| 类别 | 附加字段 |
| --- | --- |
| requirements | `quarter`（如 2027-Q1）、`baseline`（基线 git sha） |
| design | `code`（对应实现路径 glob，如 `packages/{core,clang}/src`） |
| guides | `cli`（对应 CLI 版本或命令集） |
| delivery/validation | `corpus`、`commit`（被测代码 sha）、`toolchain` |
| delivery/comparison | `tool`、`version`、`corpus`、`commit` |
| delivery/release | `version`、`tag` |
| architecture | `decides`（本文件裁决的问题清单） |

### 7.2 `docs/README.md` 索引模板

`docs/README.md` 是 docs/ 的唯一入口，内容模板：

```markdown
# 洛书文档索引

> 按类别列出全部文档；状态以各文档 front-matter 为准，本表同步维护。
> 新增、移动、状态变更必须在同一提交更新本表。

## 需求
| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [2027-Q1 需求清单](requirements/2027-Q1.md) | active | 观澜 | 2026-12-03 | 2027 Q1 需求与能力目标 |

## 设计
| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |
| --- | --- | --- | --- | --- |
| [系统设计](design/system-design.md) | active | 承宇 | 2026-12-03 | 架构、数据模型、流水线 |

## 指南 / 交付 / 架构主题 / 工程规范
（各设一节，行格式同上）
```

### 7.3 评审与状态规则

1. 新文档从 `draft` 开始，提交评审（任务 Thread 或 PR）后改 `review`。
2. `review → active` 须记录评审人意见与结论（在文档 `reviewers` 字段与提交/Thread 中留痕）；需求与交付类另须白砚确认。
3. 文档状态与 `docs/README.md` 索引不一致视为不合规；索引是门禁依据。
4. 状态为 `superseded` 的文档必须在 `superseded_by` 写明取代者路径，且不得删除历史内容；取代方的 `supersedes` 应同时指向被取代文档（双向一致）。

### 7.4 过期与归档规则

| 类别 | 过期/复核条件 | 归档动作 |
| --- | --- | --- |
| requirements | 新的季度需求清单生效时 | 旧清单改 `superseded` 并链接新清单；保留原位 |
| design | 实现与设计偏离，或连续 2 个发布未同步更新 | 先更新；确实无法同步时保持 `active` 并在 `scope` 中注明差距与下次复核日期；被新设计取代后改 `superseded` 并在 `superseded_by` 写新路径 |
| guides | CLI 命令/参数变化 | 同提交更新；旧版本指南 `superseded` |
| delivery/validation、comparison | 同语料/新版本出现新报告 | 旧报告 `superseded` → 移入 `delivery/archive/`（保留可读） |
| delivery/release | 不再维护的版本 | 保留；不删除（发布记录是历史事实） |
| architecture | 被新决策取代 | 旧文档 `superseded` 并链接新文档 |
| engineering | 流程变更 | 直接修订并更新 `updated`；停用时 `archived` |

### 7.5 可执行检查清单（人工，逐条勾）

1. 文件是否放在 §5 映射表对应的类别目录？
2. 文件名是否符合 §4.3 命名规则（kebab-case、无空格中文、无多余版本号）？
3. front-matter 9 个通用字段（含 `superseded_by`）是否齐全，类别附加字段是否补齐？
4. `status` 是否与实际进度一致（草稿不得写 `active`）？
5. `docs/README.md` 是否已加/更新该文档的索引行？
6. 文中所有相对链接是否指向存在的文件（§6.4 ②）？
7. 引用代码的位置是否写清 `文件:行号` 或路径 glob？
8. 交付类文档是否含复现命令、被测代码 `commit`、原始数字？
9. 过期/被取代的文档是否已改状态并写明取代者？
10. 本次改动是否只含文档（除非任务明确含代码）？

### 7.6 机器可校验规则（校验器实现口径）

以下规则供文档合规校验器（D-03）直接实现，校验器**以本节为唯一口径**；本方案未覆盖的情况默认判为「不合规」，由校验器输出到问题列表。本节由承宇维护，玄策按此实现，白砚按此复跑。

**A. 校验范围与类别判定**

- 校验根：仓库根下的 `docs/`。
- 受检文档集合 `VALIDATED` = `docs/**/*.md` 去掉以下排除项：
  - `docs/README.md`（索引本身，另行按 B 节校验）；
  - `docs/engineering/templates/**`（模板，占位内容不要求真实元数据）；
  - `docs/delivery/archive/**`（归档，保留历史，不要求索引覆盖）；
  - 以 `.` 开头的文件（脚本生成物，如 `docs/.generated.md`）。
- 类别**由目录路径判定，不由 front-matter 声明**（避免两份真相）。映射表（路径前缀必须精确匹配，含末尾 `/`）：

| 目录（相对仓库根，含 `/`） | 类别标识 |
| --- | --- |
| `docs/requirements/` | `requirements` |
| `docs/design/` | `design` |
| `docs/guides/` | `guides` |
| `docs/delivery/validation/` | `delivery/validation` |
| `docs/delivery/comparison/` | `delivery/comparison` |
| `docs/delivery/release/` | `delivery/release` |
| `docs/architecture/` | `architecture` |
| `docs/engineering/` | `engineering` |

- 直接位于 `docs/` 根下的 `.md`（`docs/README.md` 除外）判为不合规（未归类）。
- front-matter **不得出现 `category` 字段**；出现即判不合规。
- 仓库根 `README.md`、`README.zh-CN.md` 不在 `docs/` 下，不参与本校验。

**B. 索引文件与条目格式**

- 索引路径固定为 `docs/README.md`。
- 索引中每条文档条目必须是**同一行内的 Markdown 链接**，格式固定为：

```markdown
| [标题](相对路径.md) | 状态 | 负责人 | 更新时间 | 摘要 |
```

- 链接目标规则：相对 `docs/` 目录的路径，以 `.md` 结尾，不得以 `/` 或 `./` 开头，例如 `design/system-design.md`。
- 校验器算法：
  1. 从 `docs/README.md` 提取所有 `\[[^\]]+\]\(([^)]+\.md)\)` 形式的链接，规范化（去掉 `./`、统一 `/`）得到 `INDEXED`；
  2. 覆盖性：`VALIDATED` 中每个文档都必须在 `INDEXED` 中出现**恰好一次**；
  3. 有效性：`INDEXED` 中每个目标必须存在（即 `docs/<target>` 是文件）；
  4. 索引自身不要求被索引。
- 索引表格之外的散落链接不计入覆盖，校验器只认表格行中的链接。

**C. front-matter 必需键（按类别）**

通用必填键（所有 `VALIDATED` 文档）：`title`、`status`、`owner`、`reviewers`、`updated`、`scope`、`related`、`supersedes`、`superseded_by`。

类别附加必填键：

| 类别 | 附加必填键 |
| --- | --- |
| `requirements` | `quarter`、`baseline` |
| `design` | `code` |
| `guides` | `cli` |
| `delivery/validation` | `corpus`、`commit`、`toolchain` |
| `delivery/comparison` | `tool`、`version`、`corpus`、`commit` |
| `delivery/release` | `version`、`tag` |
| `architecture` | `decides` |
| `engineering` | 无（仅通用键） |

取值规则（校验器逐条匹配）：

| 键 | 合法值 |
| --- | --- |
| `title` | 非空字符串 |
| `status` | 枚举值，只允许小写：`draft` \| `review` \| `active` \| `superseded` \| `archived` |
| `owner` | 格式 `姓名（角色）`，正则 `^[^（）]+（[^（）]+）$`，例如 `承宇（架构）`；角色取自团队角色名（架构/业务/验收/编程/UX/主理人/执行），姓名取自成员表 |
| `reviewers` | 非空数组，至少 1 项；每项为非空字符串（建议同 `owner` 格式） |
| `updated` | `YYYY-MM-DD`，正则 `^\d{4}-\d{2}-\d{2}$` |
| `scope` | 非空字符串 |
| `related` | 数组（可空）；每项为非空字符串路径 |
| `supersedes` | `null`，或相对 `docs/` 的路径且以 `.md` 结尾 |
| `superseded_by` | `null`，或相对 `docs/` 的路径且以 `.md` 结尾；`status=superseded` 时必须为路径（规则 C3） |
| `quarter` | `^\d{4}-Q[1-4]$`（如 `2027-Q1`） |
| `baseline`、`commit` | 7–40 位小写十六进制 git sha，正则 `^[0-9a-f]{7,40}$` |
| `version` | 正则 `^v?\d+\.\d+\.\d+$` |
| `tool`、`corpus`、`toolchain`、`code`、`cli`、`decides` | 非空字符串 |

**D. 文件名命名规则（按类别正则，文件 basename 匹配）**

| 类别 | 文件名正则 | 示例 |
| --- | --- | --- |
| `requirements` | `^\d{4}-Q[1-4]\.md$` 或 `^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$` | `2027-Q1.md`、`2026-12-03-doc-taxonomy-fix.md` |
| `requirements`（`docs/requirements/q2/` 专题子目录） | `^[a-z0-9]+(-[a-z0-9]+)*\.md$`，或沿用上行 requirements 的两条正则 | `competitors.md`、`agent-harness.md`、`q1-carryover.md`、`2027-Q2.md` |
| `design` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `system-design.md` |
| `guides` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `usage-guide.md` |
| `delivery/validation` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `rxrpc.md` |
| `delivery/comparison` | `^[a-z0-9]+(-[a-z0-9]+)*-\d+\.\d+\.\d+\.md$` | `codegraph-1.6.7.md` |
| `delivery/release` | `^v\d+\.\d+\.\d+\.md$` | `v0.1.0.md` |
| `architecture` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `data-schema.md` |
| `engineering` | `^[a-z0-9]+(-[a-z0-9]+)*\.md$` | `doc-taxonomy.md` |

- `docs/requirements/q2/` 是 requirements 的**专题子目录**：类别仍为 `requirements`（front-matter 仍须 `quarter`、`baseline`），文件名按 kebab-case 专题名（不强制季度前缀），也允许沿用 requirements 的季度/日期命名；`docs/requirements/` 根下的文件仍必须匹配季度/日期命名（例如 `notes.md` 仍判 D1，规则不外溢到 q2 之外）。
- 校验器提供 `node scripts/check-docs.mjs --self-test`：在系统临时目录构造 q2 正/负例夹具（kebab 命名通过、未索引 B1、缺 front-matter C1、非法 status C2、大写/下划线 D1、非 q2 文件规则不外溢、重复索引 B3、索引目标不存在 B2），只读临时目录、不写仓库，便于验收人复跑负例。

**E. 校验器行为约定**

- 输入：仓库根目录；输出：每条问题一行 `路径: 规则编号 说明`。
- 有任一问题 → 退出码 1；全部通过 → 退出码 0。规则编号可用 `A1`–`A3`（范围/类别）、`B1`–`B3`（索引）、`C1`–`C3`（front-matter，其中 C3：`status=superseded` 但 `superseded_by` 为空）、`D1`（命名）。
- 本文件 `docs/engineering/doc-taxonomy.md` 自身受检（类别 `engineering`，状态 `draft` 或 `active` 均可）。
- 规则变更须同时改本节与校验器，并在本文件 `updated` 字段与 `docs/README.md` 索引中留痕。

## 8. 后续实现卡拆分建议

| 卡 | 内容 | writeScopes | 验收要点 |
| --- | --- | --- | --- |
| D-01 迁移卡 | 执行 §6：`git mv` + §6.3 引用修复 + 创建 `docs/README.md` 索引 + 给 5 份存量文档补 front-matter（内容不改） | `docs/`、`README.md`、`README.zh-CN.md` | §6.4 校验全过；旧路径 0 命中；`git log --follow` 保留历史；单提交 |
| D-02 模板卡 | 新增 `docs/engineering/templates/{requirement,design,validation,comparison}.md` 与 front-matter 字段说明 | `docs/engineering/` | 模板含全部字段与示例；与本规范一致 |
| D-03 CI 校验卡 | 新增 `scripts/check-docs.mjs`：校验 front-matter 字段（含 C3 取代链）、索引一致性、相对链接存在性；接入 `pnpm` 脚本（不写产品代码） | `scripts/`、`package.json` | 故意破坏任一规则时脚本非 0 退出；正常仓库退出 0 |
| D-04 索引补全卡（可选，可并入 D-01） | 若 D-01 不包含存量 front-matter 补全，则本卡单独补 | `docs/` | 5 份存量文档均含 front-matter 且索引一致 |

## 9. 待 Human 拍板（均附推荐答案）

| # | 待决问题 | 选项 | 推荐答案 | 理由 |
| --- | --- | --- | --- | --- |
| Q-1 | `guides/` 是否独立成类，还是并入 `delivery/`？ | A 独立 `guides/`；B 并入 `delivery/guides/` | A 独立 | 使用手册的读者与交付证据的读者不同；独立类让根 README 链接语义清晰；只多一个目录，成本低 |
| Q-2 | 是否在旧路径保留兼容存根（文件/软链），避免外部引用失效？ | A 不留，一次性替换仓库内引用；B 留 `docs/design.md` 等存根指向新位置 | A 不留 | 仓库尚未发布 v1.0（README 自述 API 仍演进），外部引用有限；存根会长期制造两份真相，清理成本更高 |
| Q-3 | 「交付」类是否包含验证与对比报告，还是只含发布说明？ | A 含验证/对比/发布三类；B 只含发布说明 | A 含三类 | 验证与对比是验收证据，正是「交付」要回答的问题；用子目录区分，不混淆 |
| Q-4 | 架构主题与设计的边界：数据模型、入口规则、评测口径放哪里？ | A `design/` 放整体与模块设计，`architecture/` 放单题决策与契约（data-schema、entry-rules、benchmarks）；B 全部并入 `design/` | A | 单题文档便于独立评审与更新；`design.md` 已经 217 行，继续塞入会变成第二个大杂烩 |
| Q-5 | front-matter 是否强制，存量文档何时补？ | A 新增必填、存量在迁移提交中一次补齐；B 全部强制且另开补全卡；C 不强制 | A | 迁移提交是唯一一次「全量动文件」的窗口，一次补齐成本最低；另开卡会拖到遗忘 |

## 10. 验收对照与自检记录

### 10.1 与任务验收清单逐项对照

| 验收要求 | 本文件位置 |
| --- | --- |
| 目录树覆盖需求、设计、交付、架构 topic 等，每类含用途、归属角色、命名、生命周期、合规 | §3 目录树、§4.1 速查表、§4.2–4.3 |
| 现有 docs/ 全部文档及根 README 逐文件映射、给理由、无遗漏 | §5（7 份文件 + 索引 + 本文件） |
| 分步迁移方案（git mv、链接修复、回滚），明确本轮不执行 | §6（6.1–6.5）、§1 开头声明 |
| 可执行合规机制（front-matter 字段、索引/评审/归档规则）与实现卡拆分 | §7（7.1–7.5）、§8 |
| 末尾待 Human 拍板 ≤5 条，均带推荐答案 | §9（Q-1…Q-5） |
| 无代码改动、无未验证承诺 | 本文件为唯一新增文件；§6 迁移方案明确「本轮不执行」 |

### 10.2 自检记录（2026-12-03）

- 文档头部含 front-matter（title/status/owner/reviewers/updated/scope/related/supersedes/superseded_by）。
- 2026-12-03 按白砚退回意见修订（5 条，均在本文档内闭合）：§6.3 补 `usage-guide.md` 替换规则（4 行）并把 46 行口径改为「需改动」；§6.4 排除本规范自身并增加裸引用检查；§7.4 去掉枚举外的 `stale`，改用 5 状态＋`scope` 注明差距；§7.1/§7.5/§7.6 通用字段由 8 个增为 9 个并新增 `superseded_by`（含规则 C3）；§8 D-03 写作用域改为 `scripts/`、`package.json`。
- 2026-12-04 新增 §7.6-D 的 `docs/requirements/q2/` 专题子目录命名规则（q2 下允许 kebab-case，不强制季度前缀；规则不外溢到 requirements 根目录），校验器同步支持并用 `--self-test` 覆盖 9 个正/负例；不影响既有 requirements/其他类别规则。
- 行数与结构：见提交证据中的 `wc -l` 与章节 `grep -n '^#'`。
- 引用清单来源：`git ls-files docs README*` + 逐文件 `grep -n` 旧路径，行号与 §6.3 一致。
- 本轮 `git status --short`：仅 `docs/engineering/doc-taxonomy.md` 新增，无代码改动、无文件移动。

## 附录 A 需改动的行号（迁移核对用）

| 文件 | 含旧路径的行 |
| --- | --- |
| `README.md` | 147、162、206、207、208、209 |
| `README.zh-CN.md` | 101、131 |
| `docs/design.md` | 191 |
| `docs/usage-guide.md` | 456、479、480、481 |
| `docs/requirements/2027-Q1.md` | 7、41、42、51、55、73、95、119、120、121、158、160、163、164、165、166、191、192、193、216、238、261、262、285、336、378、541、558、559、560、561、562、563 |
| `docs/validation-rxrpc.md` | 无（文件内不引用其他文档） |
| `docs/compare-codegraph.md` | 无（文件内不引用其他文档） |
