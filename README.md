# Luoshu (洛书) — Source-Level Code Graph for C/C++

**A source-level code graph and call-graph engine for C/C++**, built on **Clang + LLVM + SVF** and orchestrated in **Node.js / TypeScript**.

Luoshu parses real-world C/C++ projects (Kbuild, CMake, Make, anything that can emit `compile_commands.json`), extracts every project symbol, resolves call edges at three levels of precision, and persists the result as a queryable SQLite graph — so you can ask *"who calls this?"*, *"what does this call?"* and *"what is the path between them?"* with compiler-grade accuracy.

Chinese documentation: [README.zh-CN.md](README.zh-CN.md)

---

## Why

Two guarantees drive the design:

| Guarantee | How it is achieved |
|---|---|
| **1. Nothing is missed** — every function, variable, field, enum, typedef | Full Clang AST via a libclang extractor; project-internal symbols are never filtered heuristically. Cross-checked against `nm` on a real kernel subsystem: zero real function omissions. |
| **2. Call edges are accurate and complete** | Three-tier resolution: AST direct calls (certain) → class-hierarchy analysis for virtual dispatch (conservative, complete) → SVF Andersen points-to analysis for function pointers, callbacks and vtables (precise). Every edge records which mechanism produced it, so results are explainable and filterable. |

---

## How it works

```
C/C++ sources
   │  ① compile_commands.json (exact include paths / defines / std level)
   │     fallback: heuristic discovery, or header-only mode
   ▼
luoshu-extract  (C program over the libclang API — emits only project-owned
                 declarations; ast-dump=json parser kept as fallback)
   │  → symbols, direct call edges, inheritance edges, virtual-cha edges
   │
   ▼  clang -emit-llvm -c  →  llvm-link (whole program)
svf-bridge  (SVF 3.4, Andersen pointer analysis, statically linked)
   │  → indirect-svf edges: function pointers / callbacks / vtable targets
   ▼
Node.js orchestrator: concurrent parse → merge & dedupe (by USR) → SQLite graph
   ▼
Query layer: CLI / QueryEngine (callees, callers, chain, reach, stats)
```

### Edge provenance

- `direct` — a `CallExpr` bound to a `FunctionDecl`; the compiler's own answer.
- `virtual-cha` — a virtual call plus class-hierarchy analysis: every override is emitted, so nothing is silently dropped.
- `indirect-svf` — an indirect call resolved by SVF Andersen to concrete targets, so function-pointer and callback chains do not break.

> Example: the `main → run_engine → handler_a` callback chain survives because `run_engine → handler_a` is an `indirect-svf` edge: `g_cb` is registered via `register_callback(handler_a)` and recovered precisely by the points-to analysis.

### External symbols

Calls into system headers, the kernel, or third-party libraries (e.g. `refcount_read`, `printf`) are materialized as lightweight *external* symbols, so `callees` never returns dangling references. They are hidden by default and can be revealed with `--system`.

---

## Quick start

```bash
# Requirements: Linux/macOS (SVF needs a Unix-like host; on Windows use WSL2),
# Node.js >= 22, clang-18 + llvm-18, cmake >= 3.23, and a one-time SVF build.

pnpm install

# Index a project
pnpm cli index examples/demo                 # AST front end only
pnpm cli index examples/demo --svf           # + SVF indirect calls
pnpm cli index <project> --headers           # also index .h/.inl as TUs

# Query
pnpm cli symbols examples/demo                       # list symbols
pnpm cli callees examples/demo main                  # what main calls
pnpm cli callers examples/demo handler_a             # who calls handler_a
pnpm cli chain   examples/demo main handler_a        # path main -> handler_a
pnpm cli reach   examples/demo main                  # everything reachable from main
pnpm cli stats   examples/demo                       # graph statistics
pnpm cli toolchain                                   # toolchain self-check
```

`<project>` is a directory (Luoshu looks for `compile_commands.json` there or in `build/`) or a path to a `compile_commands.json` file.

Real output on the Linux kernel `net/rxrpc` subsystem (38 translation units):

```
$ luoshu stats /path/to/rxrpc
符号总数: 3305（项目内 2852 + 外部引用 453）
函数类符号（项目内）: 519
调用边: 4163 (direct=4163, virtual-cha=0, indirect-svf=0)

$ luoshu chain /path/to/rxrpc rxrpc_poll rxrpc_writable
[1] rxrpc_poll -> rxrpc_writable  (1 step)
    rxrpc_poll        [af_rxrpc.c:775]
    -[direct] @ af_rxrpc.c:793
    rxrpc_writable    [af_rxrpc.c:52]
```

*(CLI messages are currently in Chinese; an English locale is on the roadmap.)*

---

## CLI reference

```
luoshu index <project> [--svf] [--headers] [--clang <path>] [--name <n>]
luoshu symbols <project> [--kind <k>] [--name <n>] [--limit <n>] [--system]
luoshu callees <project> <function> [--kinds ...] [--system] [--same-tu]
luoshu callers <project> <function> [--kinds ...] [--system] [--same-tu]
luoshu chain   <project> <from> <to> [--kinds ...] [--system] [--same-tu] [--max-depth N] [--limit N]
luoshu reach   <project> <function> [--kinds ...] [--system] [--same-tu]
luoshu stats   <project>
luoshu toolchain
```

- `<function>` accepts a plain name, a qualified name (`Shape::describe`), or a USR.
- `--kinds direct,virtual-cha,indirect-svf` filters by edge provenance.
- `--same-tu` restricts traversal to calls within the same translation unit.
- `--system` reveals external/system symbols and call edges.

---

## Data model

A graph is a set of typed symbols plus typed edges, keyed by **USR** (Clang's stable unique symbol identifier):

| Entity | Fields (abridged) |
|---|---|
| `Symbol` | `usr, name, qualifiedName, kind, file, line, col, endLine, linkage, mangledName, isDefinition, isVirtual, isPureVirtual, parentUsr, typeText, signature, isExternal` |
| `CallEdge` | `callerUsr, calleeUsr, kind (direct \| virtual-cha \| indirect-svf), callSite{file,line,col}` |
| `InheritEdge` | `derivedUsr, baseUsr, access, isVirtual` |

Persisted in SQLite (via Node's built-in `node:sqlite`, zero native modules) at `.luoshu/<name>.graph.db`, with indexed tables for symbols, call edges, inheritance edges, translation units, and metadata.

---

## Validation on real code

Benchmarked against the Linux kernel **`net/rxrpc`** subsystem (38 C translation units, kernel headers, no modifications to the code):

| Metric | Result |
|---|---|
| Translation units indexed | 38 / 38 |
| Symbols | 3,305 (2,852 project + 453 external) |
| Call edges | 4,163 direct; 0 dangling |
| Symbol completeness | cross-checked with `nm`: every "missing" symbol was a macro- or compiler-generated symbol, plus one system `static inline` — no real function omitted |
| Call accuracy | `rxrpc_writable` callers exactly match source call sites (`af_rxrpc.c:64`, `af_rxrpc.c:793`); cross-TU chains verified (`rxrpc_sendmsg → rxrpc_do_sendmsg → rxrpc_send_data → rxrpc_queue_packet`) |
| Full index time | ~7 minutes on 20 cores (including kernel header preprocessing) |

A detailed report is in [docs/delivery/validation/rxrpc.md](docs/delivery/validation/rxrpc.md); an independent comparison against another graph tool on the same codebase is in [docs/delivery/comparison/codegraph-1.6.7.md](docs/delivery/comparison/codegraph-1.6.7.md).

---

## Repository layout

```
packages/
├── core/    # types, in-memory graph, query engine (pure TS)
├── clang/   # compile_commands parsing, libclang extractor, clang/LLVM driver
├── svf/     # SVF bridge: bitcode → Andersen analysis → indirect edges
├── store/   # SQLite persistence (node:sqlite, no native modules)
└── cli/     # CLI entry point and commands
.dev/        # one-shot environment scripts (LLVM / Node / SVF setup, bridge build)
examples/    # C/C++ corpus: direct calls, callbacks, virtual dispatch, macros, templates, overloads, cross-TU
docs/            # requirements, design, guides, delivery, architecture, engineering
├── requirements/   # quarterly requirement lists (2027-Q1.md)
├── design/         # system design (system-design.md)
├── guides/         # user guides (guides/usage-guide.md)
├── delivery/       # validation, comparison and release evidence
├── architecture/   # single-topic architecture decisions (reserved)
└── engineering/    # documentation process and templates (doc-taxonomy.md)
```

### Building from source

```bash
# Inside WSL2 Ubuntu / a Debian-like host (as root for the system packages):
bash .dev/setup-llvm.sh    # clang-18 / llvm-18-dev / lld-18
bash .dev/setup-node.sh    # Node 22 + pnpm
bash .dev/setup-svf.sh     # clone SVF 3.4
bash .dev/build-svf.sh     # build the svf-bridge binary
pnpm install
pnpm typecheck
```

`LUOSHU_CLANG=/path/to/clang` overrides the auto-detected compiler.

---

## Offline, air-gapped deployment

Luoshu ships as a **fully self-contained tarball** (no package manager, no network on the target machine): Node runtime, Clang/LLVM shared libraries, resource headers, system C/C++ headers, the libclang extractor and the SVF bridge are bundled, with binaries patched to load from the bundle.

- Patched with `patchelf --set-interpreter` + `--force-rpath` so transitive shared-library dependencies resolve inside the bundle.
- Bundled glibc/libstdc++ allow it to run on older distributions; validated on a bare **CentOS 7.9 (glibc 2.17)** container with no network: `index`, `callees`, `stats`, and even `--svf` all pass.
- Build script: [`build-offline.sh`](https://github.com/your-org/luoshu) (in the release tooling).

```bash
tar -xzf luoshu-offline.tar.gz
sudo bash install.sh
luoshu toolchain
```

---

## Limitations

- Indirect-call resolution is bounded by Andersen analysis: call sites outside the analyzed bitcode (e.g. kernel core callbacks invoked from another subsystem) and `static const struct` function-pointer tables are not always resolved.
- Template instantiations do not produce standalone symbols (the instantiation code is attributed to the template's source location); macro-generated functions are not emitted.
- The CLI output is currently Chinese-only.
- Public API surface is still evolving before a 1.0 release.

## Documentation

- [Design](docs/design/system-design.md) — requirements, architecture, data model, pipeline
- [Usage guide](docs/guides/usage-guide.md) — full command reference and API
- [rxrpc validation](docs/delivery/validation/rxrpc.md) — real-world accuracy/completeness report
- [Tool comparison](docs/delivery/comparison/codegraph-1.6.7.md) — head-to-head against another graph engine

## License

[MIT](LICENSE) © 2026 xbbcome
