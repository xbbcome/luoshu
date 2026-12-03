#!/usr/bin/env node
/**
 * 洛书 bench 公共库：把 Windows 路径转成 WSL 路径，并在 WSL 里驱动 CLI。
 *
 * 为什么要在 WSL 里跑：本仓库的 node_modules 是在 WSL 安装的（tsx 等为 Linux
 * 二进制），Windows 侧无法直接执行 CLI。QA 复跑时同样适用。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** 默认在本脚本所在仓库执行；用 LUOSHU_BENCH_REPO 指定干净基线工作树（如 git worktree add 出来的版本） */
export const REPO_DIR = process.env.LUOSHU_BENCH_REPO
  ? resolve(process.env.LUOSHU_BENCH_REPO)
  : resolve(HERE, '..', '..');
export const DEFAULT_CORPUS = 'D:\\code-space\\rxrpc';
export const DEFAULT_NAME = 'rxrpc';

/** 默认的 WSL 发行版与解释器（可用环境变量覆盖） */
export const WSL_DISTRO = process.env.LUOSHU_BENCH_WSL_DISTRO || 'Ubuntu';
export const WSL_NODE = process.env.LUOSHU_BENCH_NODE || 'node';
export const CLI_ENTRY = 'node_modules/tsx/dist/cli.mjs';
export const CLI_MAIN = 'packages/cli/src/main.ts';

/** D:\code-space\rxrpc -> /mnt/d/code-space/rxrpc ; 已是 / 开头则原样返回 */
export function toWslPath(p) {
  if (p.startsWith('/')) return p;
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (!m) return p.replace(/\\/g, '/');
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
}

export function wslRepo() {
  return toWslPath(REPO_DIR);
}

/** 在 WSL 的仓库目录里执行命令，返回 {code, stdout, stderr} */
export function runInWsl(args, opts = {}) {
  const r = spawnSync(
    'wsl',
    ['-d', WSL_DISTRO, '--cd', wslRepo(), '-e', ...args],
    { encoding: 'utf8', timeout: opts.timeout ?? 0, maxBuffer: 256 * 1024 * 1024 },
  );
  return {
    code: r.status ?? -1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    signal: r.signal,
  };
}

/** 在 WSL 里跑洛书 CLI：cliRun(['index', corpusWsl, '--name', name]) */
export function cliRun(cliArgs, opts = {}) {
  return runInWsl([WSL_NODE, CLI_ENTRY, CLI_MAIN, ...cliArgs], opts);
}

/** 创建一个本次运行的日志目录（WSL 侧 /tmp），返回 wsl 与 windows 两种视角的路径 */
export function makeLogDir() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const wslDir = `/tmp/luoshu-bench/${ts}`;
  runInWsl(['bash', '-lc', `mkdir -p ${wslDir}`]);
  return { wsl: wslDir, label: ts };
}

/** 把一段输出记进日志文件（WSL 侧路径） */
export function logTo(wslDir, name, title, text) {
  const body = `$ ${title}\n${text}\n`;
  runInWsl(['bash', '-lc', `cat >> ${wslDir}/${name} <<'LUOSHU_EOF'\n${body}\nLUOSHU_EOF`]);
}

export function writeLocal(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, text, 'utf8');
}

/** 读取命令参数：--k v 或 --flag */
export function parseArgs(argv, defaults = {}) {
  const out = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

export { join };
