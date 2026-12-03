# 洛书 · C/C++ 代码图谱工具

English documentation: [README.md](README.md)

面向 C/C++ 场景的代码图谱工具，底座为 **Clang + LLVM + SVF**，编排与构建语言为 **Node.js（TypeScript）**。

聚焦两大核心诉求：

| 诉求 | 实现机制 |
|---|---|
| ① 函数 + 变量**找的全** | Clang 完整 AST（`-ast-dump=json`）——每个函数/变量/类/方法/枚举/typedef/模板实例化/隐式成员，一个不漏 |
| ② 调用链路**准确性与完整性高** | 三级解析：AST 直接调用（确定）+ CHA 虚函数分派（保守完整）+ SVF Andersen 指针分析（函数指针/回调精确解析） |

---

## 快速开始

```bash
# 0. 前置：WSL2 Ubuntu 24.04，Node 22（详见下方"环境准备"）

# 1. 安装依赖（TypeScript workspace）
pnpm install

# 2. 索引一个 C/C++ 项目（自动探测编译参数）
pnpm cli index examples/demo            # 只做 AST 前端（符号 + 直接/虚调用）
pnpm cli index examples/demo --svf      # 叠加 SVF，补齐函数指针等间接调用
pnpm cli index <项目> --headers         # 额外把 .h/.inl 头文件作为 TU 索引

# 3. 查询调用链
pnpm cli symbols examples/demo                       # 全量符号
pnpm cli callees examples/demo main                  # main 调用了谁
pnpm cli callers examples/demo handler_a             # 谁调用了 handler_a
pnpm cli chain   examples/demo main handler_a        # main -> handler_a 的调用路径
pnpm cli reach   examples/demo main                  # main 可达的全部函数
pnpm cli stats   examples/demo                       # 图谱统计
pnpm cli toolchain                                   # 检查 clang/llvm/svf 工具链
```

`<project>` 可为项目目录（自动找 `compile_commands.json`，找不到则启发式发现 `-I` 目录），或显式 `compile_commands.json` 路径。

---

## 工作原理

```
C/C++ 源码
   │  ① compile_commands.json 解析（精确 include/宏/标准）——缺失时启发式兜底
   ▼
luoshu-extract（libclang C API，只取项目内符号；回退 ast-dump=json） → 符号 + 直接调用边 + 继承层次 + 虚调用(CHA)
clang -emit-llvm -c                          →  每 TU bitcode
   │
   ▼  llvm-link 全程序链接
svf-bridge（SVF Andersen 全程序指针分析）   →  间接调用边（函数指针/回调/vtable 精确目标）
   │
   ▼
Node 编排层：解析/合并/去重（mangled name 对齐）→ SQLite 图谱 → 查询引擎
```

**三级调用解析（边类型标注来源，可解释）**：

- `direct` —— AST 确定，`CallExpr → FunctionDecl`；
- `virtual-cha` —— AST 捕获虚调用 + 类层次分析（CHA），保守给出所有 override；
- `indirect-svf` —— SVF Andersen 指针分析，把 `(*fp)()`、`obj->method()` 精确解析到具体目标，**避免函数指针/回调断链**。

示例（`examples/demo`）：`main → run_engine → handler_a` 这条回调链，其中 `run_engine → handler_a` 是 `indirect-svf` 边——`g_cb` 函数指针经 `register_callback(handler_a)` 注册后被 SVF 精确解析，调用链不中断。

**外部符号（isExternal）**：项目代码调用的系统头/内核/第三方库函数（如 `refcount_read`、`printf`）会以轻量符号入图（仅声明位置与类型），保证 `callees` 不出现悬空边；查询默认隐藏，`--system` 显示。

---

## 命令一览

```
luoshu index <project> [--svf] [--headers] [--clang <path>] [--name <n>]   构建图谱
luoshu symbols <project> [--kind <k>] [--name <n>] [--limit <n>] [--system]  列符号
luoshu callees <project> <function> [--kinds ...] [--system] [--same-tu]   谁被我调用
luoshu callers <project> <function> [--kinds ...] [--system] [--same-tu]   谁调用我
luoshu chain  <project> <from> <to> [--kinds ...] [--system] [--same-tu] [--max-depth N] [--limit N]  调用路径
luoshu reach  <project> <function> [--kinds ...] [--system] [--same-tu]     可达子图
luoshu stats  <project>                                         图谱统计
luoshu toolchain                                                工具链自检
```

`<function>` 可为函数名、全限定名（`Shape::describe`）或 USR。

**头文件 / `.inl`**：被 TU `#include` 的 `.inl` 会随 TU 自动索引（符号位置指向 `.inl`）；纯头文件库（无 `.c/.cpp`）会自动进入「头文件模式」，已有编译单元的项目可用 `--headers` 额外收录头文件。

---

## 仓库结构（pnpm monorepo）

```
packages/
├── core/    # 类型 + 图模型 + 调用链查询引擎（纯 TS，平台无关）
├── clang/   # clang 驱动：compile_commands 解析、AST JSON 解析、bitcode 生成
├── svf/     # SVF 桥接：调 svf-bridge，映射 mangled name -> USR，产出间接边
├── store/   # 持久化（SQLite，node:sqlite 零原生依赖）
└── cli/     # CLI 入口与命令
.dev/        # 环境构建脚本（LLVM/Node/SVF 一键安装、svf-bridge 编译）
examples/    # C/C++ 测试语料（直接/函数指针/虚函数/宏/模板/重载/跨TU）
docs/            # 需求/设计/指南/交付/架构/工程规范
├── requirements/   # 季度需求清单（2027-Q1.md）
├── design/         # 系统设计（system-design.md）
├── guides/         # 使用手册（guides/usage-guide.md）
├── delivery/       # 验证、对比与发布等交付证据
├── architecture/   # 单题架构决策（预留，新文档放入）
└── engineering/    # 文档流程与模板（doc-taxonomy.md）
```

---

## 环境准备（WSL2 Ubuntu）

在 Windows 主机仅需 Node + WSL；原生后端（clang/llvm/svf）全部跑在 WSL 内（SVF 仅完整支持 Linux/macOS，且 LLVM 版本需一致）。

```bash
# 在 WSL 内（root）：
bash .dev/setup-llvm.sh    # 安装 clang-18 / llvm-18-dev / lld-18（清华镜像源）
bash .dev/setup-node.sh    # 安装 Node 22 + pnpm 到 /opt/node22
bash .dev/setup-svf.sh     # 克隆 SVF 3.4（gitclone.com 镜像）
bash .dev/build-svf.sh     # 编译 svf-bridge（含 SvfCore/SvfLLVM，约几分钟）
```

> 说明：`.dev/setup-svf.sh` 会尝试 gitclone.com → ghproxy.net → github；`.dev/build-svf.sh` 默认 `-DSVF_WARN_AS_ERROR=OFF`（GCC 13 下 SVF 自身有未用变量告警，否则 `-Werror` 会中断构建）。

### 手动指定工具链

```bash
export LUOSHU_CLANG=/path/to/clang       # 覆盖自动探测的 clang（默认 clang-18）
pnpm cli index <project> --clang <path>  # 或命令行指定
```

---

## 设计文档

完整方案（诉求拆解 / 选型理由 / 数据模型 / 流水线 / 验证策略）见 [docs/design/system-design.md](docs/design/system-design.md)。

## 许可证

[MIT](LICENSE) © 2026 xbbcome
