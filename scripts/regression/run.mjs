#!/usr/bin/env node
/**
 * 洛书分层回归入口。
 *
 * 用法（在仓库根目录、WSL 内运行）：
 *   node scripts/regression/run.mjs --layer core
 *   node scripts/regression/run.mjs --layer all
 *
 * 六层及其依赖见 docs/engineering/regression-plan.md。
 * 单层失败立即以非零退出，并打印失败层、步骤与原因；--layer all 按依赖
 * 顺序执行，任一层失败即停止，不运行其上层。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_FILE_RE = /\.test\.(?:ts|mts|js|mjs)$/;
const LAYER_ORDER = ['core', 'extractor', 'store', 'svf', 'cli', 'e2e'];

const USAGE = `洛书分层回归入口

用法:
  node scripts/regression/run.mjs --layer <层>
  node scripts/regression/run.mjs --layer all

层:
  core       core 查询层（packages/core）
  extractor  解析层（packages/clang，兼容 packages/extractor）
  store      store 持久化层（packages/store）
  svf        SVF 间接调用层（packages/svf）
  cli        CLI 集成层（packages/cli）
  e2e        全链路层（examples/demo 建图 + 查询冒烟）
  all        按依赖顺序依次执行以上六层

退出码: 0 全部通过（无测试的层记 EMPTY，不判失败）；1 任一层失败；2 参数错误
`;

const LAYERS = [
  {
    name: 'core',
    title: 'core 查询层',
    testDirs: ['packages/core'],
    emptyNote: '当前无测试文件；由卡8「R-02 查询层测试」补齐',
  },
  {
    name: 'extractor',
    title: 'extractor 解析层',
    testDirs: ['packages/clang', 'packages/extractor'],
    emptyNote: '当前无测试文件；由卡7「C-01/C-02 解析层测试」补齐',
  },
  {
    name: 'store',
    title: 'store 持久化层',
    testDirs: ['packages/store'],
    emptyNote: '当前无测试文件；由卡7「schema 迁移与写入/读取测试」补齐',
  },
  {
    name: 'svf',
    title: 'SVF 间接调用层',
    testDirs: ['packages/svf'],
    emptyNote: '当前无测试文件；由卡7「间接调用点测试」补齐',
  },
  {
    name: 'cli',
    title: 'CLI 集成层',
    testDirs: ['packages/cli'],
    emptyNote: '当前无测试文件；由卡8「CLI 集成层测试」补齐',
    smoke: true,
  },
  {
    name: 'e2e',
    title: 'e2e 全链路层',
    testDirs: [],
    emptyNote: '',
    e2e: true,
  },
];

function fail(msg) {
  process.stderr.write(`[regression] ${msg}\n`);
  process.exitCode = 2;
}

/** 递归收集测试文件（按路径排序，保证输出稳定） */
function collectTests(dirRel) {
  const abs = path.join(ROOT, dirRel);
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      const p = path.join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
        walk(p);
      } else if (TEST_FILE_RE.test(name)) {
        found.push(p);
      }
    }
  };
  walk(abs);
  return found;
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

function runCmd(step) {
  const started = Date.now();
  const res = spawnSync(step.cmd, step.args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: step.timeoutMs,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  const code = res.status === null ? null : res.status;
  const reason =
    code === null
      ? res.error?.message ?? `被信号终止（${res.signal ?? 'unknown'}）`
      : code === 0
        ? ''
        : `退出码 ${code}`;
  return { code, durationMs, stdout, stderr, reason };
}

function tail(text, lines = 30) {
  const arr = text.trimEnd().split(/\r?\n/);
  return arr.slice(-lines).join('\n');
}

/** 解析 node:test TAP / spec 两种报告器的用例统计 */
function parseTestCounts(stdout) {
  const grab = (re) => {
    const m = stdout.match(re);
    return m ? Number(m[1]) : undefined;
  };
  const tests = grab(/^# tests (\d+)$/m) ?? grab(/^ℹ tests (\d+)$/m);
  const pass = grab(/^# pass (\d+)$/m) ?? grab(/^ℹ pass (\d+)$/m);
  const fail = grab(/^# fail (\d+)$/m) ?? grab(/^ℹ fail (\d+)$/m);
  return { tests, pass, fail };
}

function parseFailingTests(stdout) {
  return [...stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
}

function printLayerResult(result) {
  const { layer, status, durationMs, tests, steps, note } = result;
  let line = `[regression] layer=${layer} status=${status} tests=${tests ?? '-'} time=${durationMs}ms`;
  if (note) line += ` note="${note}"`;
  process.stdout.write(line + '\n');
}

/** 单层执行：先跑该层测试（若有），再跑该层冒烟步骤；任一步失败即返回失败 */
function runLayer(layer, ctx) {
  const started = Date.now();
  const testFiles = layer.testDirs.flatMap(collectTests);
  const results = [];
  let tests = null;
  let empty = false;

  if (testFiles.length > 0) {
    const step = {
      name: 'unit-tests',
      cmd: 'node',
      args: ['--import', 'tsx', '--test', '--test-reporter=tap', ...testFiles],
      timeoutMs: 10 * 60 * 1000,
    };
    const r = runCmd(step);
    const counts = parseTestCounts(r.stdout);
    tests = counts.tests ?? testFiles.length;
    results.push({ step, r, pass: r.code === 0 });
  } else if (layer.testDirs.length > 0) {
    empty = true;
  }

  if (layer.smoke) results.push(...runCliSmoke());
  if (layer.e2e) results.push(...runE2e(ctx));

  const failed = results.find((x) => !x.pass);
  if (failed) {
    const { step, r } = failed;
    const reason = failed.reason ? `${failed.reason}；${r.reason || '命令失败'}` : r.reason || '未知原因';
    process.stdout.write(
      `[regression] FAIL layer=${layer.name} step=${step.name}（命令：${[step.cmd, ...step.args].join(' ')}）原因：${reason}，耗时 ${r.durationMs}ms\n`,
    );
    if (step.name === 'unit-tests') {
      const names = parseFailingTests(r.stdout);
      if (names.length) {
        process.stdout.write(`[regression] 失败用例：\n${names.map((n) => `  - ${n}`).join('\n')}\n`);
      }
    }
    const out = `${r.stdout}\n${r.stderr}`.trim();
    if (out) process.stdout.write(`--- 输出末尾 30 行 ---\n${tail(out)}\n--- 输出结束 ---\n`);
    return {
      ok: false,
      layer: layer.name,
      status: 'FAIL',
      durationMs: Date.now() - started,
      tests,
      failedStep: step.name,
    };
  }

  const totalMs = results.reduce((acc, x) => acc + x.r.durationMs, 0);
  const status = empty && results.length === 0 ? 'EMPTY' : 'PASS';
  const note =
    status === 'EMPTY'
      ? layer.emptyNote
      : empty
        ? `无单元测试（${layer.emptyNote}）；已跑 ${results.length} 个冒烟步骤`
        : undefined;
  return {
    ok: true,
    layer: layer.name,
    status,
    durationMs: Date.now() - started,
    tests: empty ? 0 : tests,
    steps: results.length,
    note,
    totalStepMs: totalMs,
  };
}

function runCliSmoke() {
  return [
    {
      name: 'cli-help-exit-0',
      cmd: 'pnpm',
      args: ['cli', 'help'],
      timeoutMs: 120000,
      check: (r) => r.code === 0 && /用法:/.test(r.stdout),
      checkNote: 'help 退出码应为 0 且打印用法',
    },
    {
      name: 'cli-unknown-cmd-exit-2',
      cmd: 'pnpm',
      args: ['cli', 'nonsense'],
      timeoutMs: 120000,
      check: (r) => r.code === 2 && /未知命令/.test(r.stderr),
      checkNote: '未知命令应退出码 2 并在 stderr 提示「未知命令」',
    },
  ].map((step) => {
    const r = runCmd(step);
    const pass = step.check(r);
    return { step, r, pass, reason: pass ? '' : step.checkNote };
  });
}

/** e2e：把 examples/demo 复制到临时目录建图，再跑查询冒烟；不污染仓库内 .luoshu/ */
function runE2e(ctx) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'luoshu-regression-e2e-'));
  ctx.tmpDir = tmp;
  const demo = path.join(ROOT, 'examples/demo');
  for (const item of ['CMakeLists.txt', 'include', 'src']) {
    const src = path.join(demo, item);
    if (existsSync(src)) cpSync(src, path.join(tmp, item), { recursive: true });
  }
  const graphFile = path.join(tmp, '.luoshu', 'default.graph.db');
  const steps = [
    {
      name: 'index',
      cmd: 'pnpm',
      args: ['cli', 'index', tmp],
      timeoutMs: 5 * 60 * 1000,
      check: () => existsSync(graphFile),
      checkNote: 'examples/demo 建图后应生成 .luoshu/default.graph.db',
    },
    {
      name: 'stats',
      cmd: 'pnpm',
      args: ['cli', 'stats', tmp],
      timeoutMs: 120000,
      check: (r) => /符号总数:/.test(r.stdout) && /调用边:/.test(r.stdout),
      checkNote: 'stats 输出应包含「符号总数」与「调用边」',
    },
    {
      name: 'symbols',
      cmd: 'pnpm',
      args: ['cli', 'symbols', tmp, '--kind', 'function', '--limit', '5'],
      timeoutMs: 120000,
      check: (r) => r.stdout.includes('main'),
      checkNote: 'symbols --kind function 输出应包含 main',
    },
    {
      name: 'callees',
      cmd: 'pnpm',
      args: ['cli', 'callees', tmp, 'main'],
      timeoutMs: 120000,
      check: (r) => r.stdout.includes('init_engine'),
      checkNote: 'callees main 输出应包含直接调用 init_engine',
    },
    {
      name: 'callers',
      cmd: 'pnpm',
      args: ['cli', 'callers', tmp, 'init_engine'],
      timeoutMs: 120000,
      check: (r) => r.stdout.includes('main'),
      checkNote: 'callers init_engine 输出应包含 main',
    },
  ];
  return steps.map((step) => {
    const r = runCmd(step);
    const pass = r.code === 0 && step.check(r);
    return { step, r, pass, reason: pass ? '' : step.checkNote };
  });
}

function main(argv) {
  let layerArg = 'all';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      process.stdout.write(USAGE);
      return 0;
    }
    if (a === '--layer') {
      layerArg = argv[++i];
      if (!layerArg) {
        process.stderr.write(`[regression] --layer 需要一个值\n\n${USAGE}`);
        return 2;
      }
    } else if (a.startsWith('--layer=')) {
      layerArg = a.slice('--layer='.length);
    } else {
      process.stderr.write(`[regression] 未知参数: ${a}\n\n${USAGE}`);
      return 2;
    }
  }

  const valid = [...LAYER_ORDER, 'all'];
  if (!valid.includes(layerArg)) {
    process.stderr.write(`[regression] 未知层: ${layerArg}（可选：${valid.join('|')}）\n\n${USAGE}`);
    return 2;
  }
  const selected = layerArg === 'all' ? LAYER_ORDER : [layerArg];

  process.stdout.write(
    `[regression] 开始：layer=${layerArg} 根目录=${ROOT} node=${process.version}\n`,
  );
  const ctx = { tmpDir: null };
  const results = [];
  for (const name of selected) {
    const layer = LAYERS.find((l) => l.name === name);
    const result = runLayer(layer, ctx);
    results.push(result);
    printLayerResult(result);
    if (!result.ok) {
      const remaining = selected.slice(selected.indexOf(name) + 1);
      process.stdout.write(
        `[regression] 已停止：${name} 失败，${remaining.length ? `未运行 ${remaining.join(',')}` : '单层运行，无后续层'}\n`,
      );
      process.exitCode = 1;
      return 1;
    }
  }
  if (ctx.tmpDir && !results.some((r) => r.status === 'FAIL')) {
    rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok).length;
  const empty = results.filter((r) => r.status === 'EMPTY').length;
  const time = results.reduce((a, r) => a + r.durationMs, 0);
  process.stdout.write(
    `[regression] 结果：${failed ? 'FAIL' : 'PASS'} 层=${results.length} EMPTY=${empty} 总耗时=${time}ms\n`,
  );
  if (ctx.tmpDir) process.stdout.write(`[regression] e2e 临时目录已清理：${ctx.tmpDir}\n`);
  process.exitCode = failed ? 1 : 0;
  return failed ? 1 : 0;
}

const code = main(process.argv.slice(2));
if (code) process.exitCode = code;
