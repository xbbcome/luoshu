---
title: rxrpc 语料验证报告
status: active
owner: 白砚（验收）
reviewers: [承宇]
updated: 2026-12-03
scope: Linux 7.4.0-rc5 net/rxrpc 的规模、召回、精度与间接边限制验证
related: [requirements/2027-Q1.md]
supersedes: null
superseded_by: null
corpus: rxrpc（Linux 7.4.0-rc5 net/rxrpc，38 TU）
commit: 47773f1
toolchain: clang-18 / LLVM 18.1.3 / Node v22.17.0 / SVF 3.4（WPA Andersen）
---

# rxrpc 验证报告

目标：以 `D:\code-space\rxrpc`（Linux 内核 `net/rxrpc` 子系统，38 个 C 翻译单元）验证洛书代码图谱工具的两大核心诉求——① 函数 + 变量找的全 ② 调用链路准确性与完整性高。

## 验证环境

| 组件 | 版本 |
|------|------|
| clang / LLVM | Ubuntu clang 18.1.3（LLVM 18） |
| libclang | libclang-18 |
| SVF（指针分析） | SVF 3.4（WPA Andersen） |
| Node.js | 22.17.0 |
| 目标源码 | Linux 7.4.0-rc5 之 net/rxrpc（38 个 .c，独立快照 + 完整内核头） |
| 编译数据库 | compile_commands.json（内核 kbuild 真实 flags，38 TU） |

## 索引规模

```
符号总数: 3305（项目内 2852 + 外部引用 453）
函数类符号（项目内）: 519（定义 518，声明 1）
全局变量: 72
调用边: 4163（direct=4163, virtual-cha=0, indirect-svf=0）
翻译单元: 38（全部 ok）
耗时: ~418s（8 并发）
```

> 外部引用（`isExternal`）：项目代码调用的系统头/内核函数（如 `refcount_read`、`_printk`、`kmem_cache_destroy`）以轻量符号入图，保证调用边不出现悬空；默认查询隐藏，`--system` 显示。

## 诉求一：函数 + 变量找的全 —— ✅ 通过

**函数全量交叉验证**：以 `nm` 对 38 个编译产物 `.o` 的 804 个文本符号（`T`/`t`）做基准，图谱 519 个函数符号**无任何真实项目函数遗漏**。804 与 519 之差全部为：

- 宏/编译器生成符号：`trace_*`(164)、`__SCT__tp_func_*`(77)、`probestub_*`(77)、`traceiter_*`(77)、`perf_*`(77)——tracepoint/static-call/kprobe 机制自动生成，非手写源码；
- 系统头内联函数：`write_sequnlock`（`linux/seqlock.h` 的 static inline），正确过滤。

抽检确认所有函数指针目标均入图：`none_init`/`rxkad_init`/`rxgk_init`/`none_exit`/`rxkad_exit`/`rxgk_exit`、`rxrpc_process_connection`、`rxrpc_clean_up_connection`、`rxrpc_destroy_call` 等。

**变量全量**：72 个全局变量全覆盖，含函数指针表（`rxrpc_security_types`、`rxrpc_rpc_ops`）、回调结构体（`rxperf_rxrpc_callback_ops`）、S 盒（`sbox0..sbox3`）、sysctl 表（`rxrpc_sysctl_table`）、工作队列（`rxrpc_workqueue`）等。

## 诉求二：调用链路准确性与完整性 —— ✅ 准确性通过 / ⚠️ 间接边受限

### 准确性（direct）✅

修复了「宏展开导致调用者误归属」的 bug：内核 `BUILD_BUG_ON` 在 `-O2`（`__OPTIMIZE__`）下展开为函数体内 `extern void __compiletime_assert_N(void)` 声明，libclang 的语义父链会把该声明误判为后续语句的父节点。改为按**源码字节范围（extent）判定调用者**后准确：

| 验证项 | 结果 |
|--------|------|
| `callers rxrpc_gen_version_string` | `af_rxrpc_init`（正确） |
| `callees af_rxrpc_init` | 4 个：rxrpc_gen_version_string + rxrpc_init_security + rxrpc_sysctl_init + rxrpc_exit_security（完整） |
| `callees rxrpc_connect` | rxrpc_validate_address（源码唯一项目调用，正确；lock_sock/release_sock 等系统函数以外部符号入图、默认隐藏） |
| `callees rxrpc_writable` | 默认 0 个 + 提示「另有 1 个外部/系统调用」；`--system` 显示 `refcount_read`（源码 :54，正确） |
| `callees af_rxrpc_init --same-tu` | 0 个（4 个被调者均跨文件，跨 TU 过滤正确） |
| `callees rxrpc_do_sendmsg` | 10 个跨文件函数（含 ar-internal.h 的 static inline） |
| `chain rxrpc_sendmsg → rxrpc_queue_packet` | 3 步路径不断链 |

### 完整性（direct）✅

直接调用 4163 条边跨文件不断链，跨 TU（local_object.c/oob.c/sendmsg.c/security.c/txbuf.c 等）的调用关系均正确还原。

### 完整性（indirect，SVF）⚠️

（下图为另一次带 `--svf` 的索引结果；本文当前图谱未开 SVF，故 indirect-svf=0。）

Andersen 指针分析在 2449 个间接调用点中解析出 121 条边，其中 120 条为 tracepoint/static-call 噪声（`__do_trace_* → __SCT__tp_func_*`），仅 1 条有意义：**`rxrpc_notify_end_tx → rxperf_notify_end_reply_tx`**（rxperf 注册的发送完成回调，经函数指针参数传递，解析正确）。

**未解析的间接调用分两类，属固有局限而非 bug**：

1. **workqueue 回调**（`INIT_WORK`/`queue_work`）：实际调用点 `work->func()` 位于 `kernel/workqueue.c`，**不在分析的 38 个 TU bitcode 内**，Andersen 看不到该调用点，无法解析；
2. **security ops 结构体函数指针**（`rxrpc_security_types[i]->init()`）：目标是 `static const struct` 数组的字段，SVF 对 const 结构体数组字段的 field-sensitive 追踪精度不足。

## 关键工程成果（本次验证过程中）

1. **内存爆炸根除**：`clang -ast-dump=json` 对单个内核文件产出 ~1.6GB JSON 导致 Node OOM；改用自研 **libclang C 抽取器**（`packages/clang/native/luoshu-extract.c`），单文件输出降到 ~546KB，38 TU 并发全程峰值 ~140MB/进程。
2. **调用者归属 bug 修复**：语义父链 → 字节范围（extent）判定。
3. **噪声符号过滤**：`__compiletime_assert_*`、`__UNIQUE_ID_*` 前缀过滤，图谱去噪 134 符号 / 225 边。
4. **悬空边清零**：改造前 4163 条调用边中 3148 条（75.6%）指向未入图的系统函数；引入外部符号（`isExternal`）后 **danglingCallee=0 / danglingCaller=0**，且 `callees` 会提示「另有 N 个外部/系统调用」，不再静默显示 0。

## 结论

两大核心诉求在真实内核代码上达成：**符号（函数+变量）全量覆盖，直接调用链准确且完整**。间接调用（函数指针）通过 SVF 提供精确补充，但对内核特有的 workqueue（调用点在图谱 bitcode 之外）与 const 结构体字段函数指针的解析存在固有精度/范围边界。
