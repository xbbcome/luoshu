---
title: 洛书入口点规则与 external 占位边
status: draft
owner: 青岚（执行）
reviewers: [承宇, 白砚]
updated: 2026-12-03
scope: C-06 入口判定优先级、配置格式、kind/source/confidence 取值、external 占位边与 entries/reach 输出
related: [requirements/2027-Q1.md, engineering/data-schema.md, design/system-design.md]
supersedes: null
superseded_by: null
---

# 洛书入口点规则与 external 占位边

本文定义洛书如何从索引结果中识别“入口点”（进程入口、系统调用、操作表回调等），
以及如何为“由进程外部触发的入口”补一条 `<external>` 占位调用边。规则实现见
`packages/cli/src/commands/entry-rules.ts`，数据落 `entry_points` 表（列定义见
`docs/engineering/data-schema.md` §3.9），查询出口是 `entries` 命令与
`reach --entries`。

## 1. 判定优先级

同一函数被多条规则命中时，只保留**置信度最高**的一条；置信度相同时按下列顺序先到先得：

| 顺序 | 规则 | source 取值 | 默认 kind | confidence |
| --- | --- | --- | --- | --- |
| 1 | 项目配置 `luoshu.entries.json` 的 `entries` | `config:<name>` | 配置指定，缺省 `user-defined` | high |
| 2 | 进程入口：`main` / `wmain` / `WinMain` 的定义 | `main` | `process` | high |
| 3 | 操作表注册（抽取器的 entryHint：全局/静态变量初始化器中出现函数地址） | `op-table:<表名>.<字段>` | 按字段推断，见 §2.1 | medium |
| 4 | 内核导出符号（`__UNIQUE_ID_addressable_<name>_<n>` 别名指向的函数） | `exported-symbol` | `exported-symbol` | high |
| 5 | 命名约定（配置 `namePatterns` + 内置 `^test_`） | `name-pattern:<正则>` | 配置指定或 `test` | low |

说明：

- 第 3 条只处理抽取器给出的 hint；没有 hint 的“看起来像操作表”的初始化器不会被事后猜测。
- 第 4 条要求别名能唯一解析到项目内符号；一个别名对应多个同名符号时跳过，避免误报。
- 第 5 条默认只内置 `^test_`；项目可通过 `namePatterns` 追加，命中即 `low`，不建议把业务函数写成模式。
- `disable` 列表同时接受函数名与 USR，命中后该符号不会被任何规则收为入口。

## 2. 取值定义

### 2.1 kind（8 种，与需求 C-06 一致）

| kind | 含义 |
| --- | --- |
| `process` | 进程入口（main / wmain / WinMain） |
| `syscall` | 系统调用实现（`ksys_*`、`__x64_sys_*`、`SYSCALL_DEFINE*`） |
| `ioctl` | ioctl 处理函数 |
| `netlink` | netlink 消息处理函数 |
| `lib-api` | 库/子系统对外 API，操作表注册的回调默认归此类 |
| `exported-symbol` | `EXPORT_SYMBOL*` 导出的函数 |
| `test` | 测试入口 |
| `user-defined` | 用户配置指定或名字模式兜底 |

操作表 hint 的字段名推断（`packages/cli/src/commands/entry-rules.ts` 的 `fieldKind`）：
字段名含 `ioctl` → `ioctl`；含 `netlink` → `netlink`；其余 → `lib-api`。

### 2.2 source（6 类语义）

| source | 出现场景 |
| --- | --- |
| `config:<name>` | `luoshu.entries.json` 显式指定 |
| `main` | main / wmain / WinMain 定义 |
| `op-table:<表名>.<字段>` | 操作表注册 hint，如 `op-table:rxrpc_rpc_ops.sendmsg` |
| `exported-symbol` | 内核 EXPORT_SYMBOL 别名解析 |
| `name-pattern:<正则>` | 命名约定命中 |
| `probe` | 预留：调试/测试专用探测，当前实现不产生 |

### 2.3 confidence

- `high`：显式配置、main、EXPORT_SYMBOL 别名；
- `medium`：操作表注册（表语义依赖抽取器 hint 与字段名启发式）；
- `low`：命名约定兜底；
- `none`：`EdgeConfidence` 的保留值，入口点不使用。

## 3. 项目配置文件 `luoshu.entries.json`

放在项目根（与 `compile_commands.json` 同级），可缺省。格式：

```json
{
  "entries": [
    { "name": "rxrpc_sendmsg", "kind": "netlink" },
    { "funcUsr": "c:@F@my_entry", "kind": "user-defined" }
  ],
  "disable": ["test_helper"],
  "namePatterns": [{ "pattern": "^my_plugin_", "kind": "lib-api" }]
}
```

- `entries[].funcUsr` 优先于 `entries[].name`；两者都缺时该条忽略。
- 配置文件不是合法 JSON 或顶层不是对象时，索引不中断，读取方返回错误文本，按空配置继续（当前 CLI 在 stderr 提示）。
- 配置只影响入口判定，不改符号/边数据。

## 4. `<external>` 占位边

对每个入口函数，如果**没有任何调用边指向它**，补一条：

```text
CallEdge {
  callerUsr: "<external>",
  calleeUsr: <入口函数 USR>,
  kind: "external-entry",
  callSite: { file: <入口 file>, line: <入口 line>, col: 0 },
  confidence: <该入口的 confidence>
}
```

语义与约束：

- 表示“该入口由进程外/子系统外触发”（用户态、内核框架、网络报文等），避免调用者查询与可达性误报“无人调用”。
- 已有任意入边（包括已有的 `<external>` 边）的入口不再补；同一入口只补一条。
- 占位边随整库重写自然更新，不需要单独清理。
- `stats` / `index` 的边计数在出现该边时追加 `external-entry=N`；无入口的旧图输出不变。
- `reach --entries` 从入口向外做 BFS，`<external>` 是入边（external → entry），不参与从入口向外的可达集。
- 消费方可用 `callerUsr === "<external>"` 或 `kind === "external-entry"` 识别外部触发。

## 5. 查询出口

| 命令 | 用途 |
| --- | --- |
| `luoshu entries <project> [--kinds <kind,...>] [--json\|--ndjson]` | 列出入口点；`--kinds` 过滤；未知 kind 退出码 2 |
| `luoshu reach <project> --entries [--kinds ...] [--json\|--ndjson]` | 从全部入口并集出发求可达函数/边 |

`entries` 每条记录字段：`func_usr`、`name`、`kind`、`source`、`confidence`、`file`、`line`；
排序按 `kind`、`name`。JSON 模式沿用 R-02 包络（`schema_version="1"`、`command="entries"`、
`ok`、`project`、`data`、`meta`），NDJSON 每行一条入口记录。

## 6. 已知限制

- 操作表注册依赖抽取器 hint（当前等价于单 TU 内的初始化器扫描），跨 TU 的操作表引用可能漏检；rxrpc 全量验证由卡 20 覆盖。
- 名字模式是兜底，`low` 置信度入口默认仍会进入 `entries` 列表；调用方应按 confidence 过滤。
- `<external>` 是建模约定，不是真实调用点；不要把它的 `callSite` 当源码位置使用。
- 入口判定不改变调用边本身的语义，只新增 `external-entry` 一类入边。

## 7. 变更规则

- 新增 kind 或 source 必须同步需求 C-06、`packages/core/src/types.ts`、本文件与 `data-schema.md` §3.9。
- 调整优先级顺序属于行为变更，需在提交说明与 `entries` 测试中给出正反例。
- 本文件与实现不一致时，以 `packages/cli/src/commands/entry-rules.ts` 的实现为准，并回改本文件。
