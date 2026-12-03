# 文档模板与 front-matter 字段说明

本目录是 `docs/` 的文档模板库（对应 `docs/engineering/doc-taxonomy.md` §7.1 与 D-02 卡）。模板目录**不参与**文档合规校验（校验器把 `docs/engineering/templates/**` 整体排除），因此模板内的 `<...>` 占位符可以保留；复制成正式文档后必须替换为真实值。

## 模板清单

| 模板 | 适用类别 | 目标位置 |
| --- | --- | --- |
| [requirement.md](requirement.md) | 需求（requirements） | `docs/requirements/` |
| [design.md](design.md) | 设计（design） | `docs/design/` |
| [validation.md](validation.md) | 交付-验证（delivery/validation） | `docs/delivery/validation/` |
| [comparison.md](comparison.md) | 交付-对比（delivery/comparison） | `docs/delivery/comparison/` |
| [architecture.md](architecture.md) | 架构主题（architecture） | `docs/architecture/` |

工程规范类（`docs/engineering/*.md`，不含本目录）直接按 `doc-taxonomy.md` 本文档的写法写，不另设模板；发布记录类（`delivery/release`）按验证/对比模板裁剪即可。

## front-matter 字段说明

所有正式文档以 YAML front-matter 开头。9 个通用字段（**全部必填**）：

| 字段 | 取值规则 | 示例 |
| --- | --- | --- |
| `title` | 文档标题，与文件名主题一致 | `2027-Q1 需求清单` |
| `status` | 只能取 `draft` / `review` / `active` / `superseded` / `archived`，小写 | `draft` |
| `owner` | `姓名（角色）`，一个文档只有一个负责人 | `观澜（业务）` |
| `reviewers` | 数组，至少 1 人；需求类与交付类须含验收人白砚 | `[白砚]` |
| `updated` | `YYYY-MM-DD`，最后实质修改日期 | `2026-12-03` |
| `scope` | 一句话说明本文覆盖什么、不覆盖什么 | `2027 Q1 需求与能力目标` |
| `related` | 数组，相关文档/代码/线程引用，路径相对 `docs/` | `[design/system-design.md]` |
| `supersedes` | 本文取代的旧文档路径（新 → 旧），无则 `null` | `null` |
| `superseded_by` | 取代本文的文档路径（旧 → 新），`status: superseded` 时必填 | `null` |

类别附加字段（按目录判定，**不得**用 front-matter 的 `category` 字段声明类别）：

| 类别（目录） | 附加必填字段 |
| --- | --- |
| requirements（`docs/requirements/`） | `quarter`（如 `2027-Q1`）、`baseline`（基线 git sha） |
| design（`docs/design/`） | `code`（对应实现路径 glob） |
| guides（`docs/guides/`） | `cli`（对应 CLI 版本或命令集） |
| delivery/validation（`docs/delivery/validation/`） | `corpus`、`commit`（被测代码真实 sha）、`toolchain` |
| delivery/comparison（`docs/delivery/comparison/`） | `tool`、`version`（语义化版本）、`corpus`、`commit` |
| delivery/release（`docs/delivery/release/`） | `version`、`tag` |
| architecture（`docs/architecture/`） | `decides`（本文件裁决的问题清单，数组） |

## 使用步骤

1. 从本目录复制对应模板到目标类别目录，文件用 kebab-case 命名（见 `doc-taxonomy.md` §4.3），不要用中文文件名。
2. 替换 front-matter 占位符，按上表补齐通用字段与类别附加字段；`status` 从 `draft` 开始。
3. 正文按模板小节填写；删除文件头部的「使用说明」段。
4. 在 `docs/README.md` 对应类别表格中加一行（`| [标题](相对路径.md) | 状态 | 负责人 | 更新时间 | 摘要 |`），状态与 front-matter 一致。
5. 按 `doc-taxonomy.md` §7.5 清单自检；`status: review` 提交评审，评审通过后改 `active` 并记录评审结论。
6. 提交前可运行 `pnpm docs:check`（或 `node scripts/check-docs.mjs`）确认元数据与索引一致。

权威口径以 `docs/engineering/doc-taxonomy.md` §7 为准；本文件只做速查与示例，两者冲突时以规范为准。
