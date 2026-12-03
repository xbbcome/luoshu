# 回归夹具：def-use 与入口点断言（C-03/C-06）

本目录是 PMO 批准的作用域扩展（`examples/demo/regression-dataflow/` 仅新增），用于卡 14 验收口径「demo 上 ≥30 条 def-use 断言 100% 通过」。**不改动 `examples/demo/` 下任何现有文件。**

## 文件

| 文件 | 覆盖形态 |
| --- | --- |
| `linked_list.c` | 单链表遍历、指针赋值、解引用、复合赋值 |
| `struct_array.c` | 结构体数组下标、成员读/写、for 循环变量 |
| `fn_ptr_table.c` | 全局函数指针操作表（入口点识别）、间接调用、形参/实参 |

## 用法

```bash
pnpm cli index examples/demo --name regression
pnpm cli flow list_sum --json      # 或 --var total
pnpm cli entries --json
pnpm cli reach list_sum --entries --json
```

断言脚本会检查以下行「存在」（允许提取器多出行；每一条都必须命中），共 46 条 + 3 条入口断言。

## def-use 断言

| # | 文件:行 | 函数 | kind | 目标（变量/字段） |
| --- | --- | --- | --- | --- |
| 1 | linked_list.c:16 | list_sum | def | total（声明初始化） |
| 2 | linked_list.c:17 | list_sum | def | p |
| 3 | linked_list.c:17 | list_sum | use | head |
| 4 | linked_list.c:18 | list_sum | use | p |
| 5 | linked_list.c:19 | list_sum | def | total（复合赋值） |
| 6 | linked_list.c:19 | list_sum | read-field | p->value |
| 7 | linked_list.c:20 | list_sum | def | p（赋值） |
| 8 | linked_list.c:20 | list_sum | read-field | p->next |
| 9 | linked_list.c:22 | list_sum | return | total |
| 10 | linked_list.c:26 | list_first_value | def | first |
| 11 | linked_list.c:26 | list_first_value | read-field | head->value |
| 12 | linked_list.c:27 | list_first_value | def | ptr |
| 13 | linked_list.c:27 | list_first_value | use | first |
| 14 | linked_list.c:28 | list_first_value | def | k |
| 15 | linked_list.c:28 | list_first_value | use | k（循环条件） |
| 16 | linked_list.c:28 | list_first_value | use | k（自增） |
| 17 | linked_list.c:29 | list_first_value | def | first（复合赋值） |
| 18 | linked_list.c:29 | list_first_value | deref | ptr |
| 19 | linked_list.c:29 | list_first_value | use | ptr |
| 20 | linked_list.c:26 | list_first_value | use | head |
| 21 | linked_list.c:31 | list_first_value | return | first |
| 22 | struct_array.c:13 | weight_total | def | sum |
| 23 | struct_array.c:14 | weight_total | def | i |
| 24 | struct_array.c:14 | weight_total | use | n |
| 25 | struct_array.c:14 | weight_total | use | i（循环条件） |
| 26 | struct_array.c:14 | weight_total | use | i（自增） |
| 27 | struct_array.c:15 | weight_total | def | sum（复合赋值） |
| 28 | struct_array.c:15 | weight_total | array-index | items[i] |
| 29 | struct_array.c:15 | weight_total | read-field | items[i].weight |
| 30 | struct_array.c:15 | weight_total | use | i |
| 31 | struct_array.c:16 | weight_total | write-field | items[i].count |
| 32 | struct_array.c:18 | weight_total | return | sum |
| 33 | struct_array.c:22 | weight_average | def | total |
| 34 | struct_array.c:22 | weight_average | call-arg | items |
| 35 | struct_array.c:22 | weight_average | call-arg | n |
| 36 | struct_array.c:23 | weight_average | def | average |
| 37 | struct_array.c:23 | weight_average | use | total |
| 38 | struct_array.c:23 | weight_average | use | n |
| 39 | struct_array.c:24 | weight_average | return | average |
| 40 | fn_ptr_table.c:10 | op_send | def | x（形参） |
| 41 | fn_ptr_table.c:11 | op_send | return | x |
| 42 | fn_ptr_table.c:14 | op_recv | def | x（形参） |
| 43 | fn_ptr_table.c:15 | op_recv | return | x |
| 44 | fn_ptr_table.c:27 | dispatch | def | x（形参） |
| 45 | fn_ptr_table.c:28 | dispatch | read-field | g_ops.send |
| 46 | fn_ptr_table.c:28 | dispatch | call-arg | x |

## 入口点断言

| # | 函数 | kind | source | 依据 |
| --- | --- | --- | --- | --- |
| E1 | op_send | lib-api（或按表名推断的 syscall/netlink） | op-table | 出现在 `g_ops.send` 初始化器 |
| E2 | op_recv | lib-api（或按表名推断的 syscall/netlink） | op-table | 出现在 `g_ops.recv` 初始化器 |
| E3 | op_send / op_recv | — | — | 两者均无调用者时应有 `<external>` 占位入边 |

说明：E1/E2 的 kind 由操作表字段名（send/recv）与表名（ops）按规则推断，最终以卡 14 实现时 Thread 中写定的规则为准；断言只要求「来源为 op-table 且函数正确」，kind 允许在 lib-api/netlink/syscall 之间按规则取值。
