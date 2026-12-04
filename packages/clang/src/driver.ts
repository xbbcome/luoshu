import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ResolvedCommand } from './compile-commands.js';

export interface ClangConfig {
  /** clang 可执行文件路径（可被 LUOSHU_CLANG 环境变量覆盖） */
  clang: string;
  /** 工作目录（用于存放 bitcode 等产物） */
  workDir: string;
}

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  signal?: string | null;
  error?: string;
}

const DEFAULT_CLANG = 'clang-18';

/** 解析 clang 路径：env 覆盖 > 显式配置 > 默认 */
export function resolveClang(clang?: string): string {
  if (process.env.LUOSHU_CLANG) return process.env.LUOSHU_CLANG;
  return clang ?? DEFAULT_CLANG;
}

/**
 * 离线包（LUOSHU_HOME 打包环境）下，libclang 不会按二进制位置自动定位 clang 资源目录
 * （编译期内置路径 /usr/lib/llvm-18/... 在目标机不存在），导致 stddef.h/stdarg.h 等
 * builtin 头找不到、每个 TU 都带 error 诊断。此处显式传 `-resource-dir`。
 */
function resourceDirArgs(): string[] {
  const home = process.env.LUOSHU_HOME;
  if (!home) return [];
  const clangLib = join(home, 'lib', 'clang');
  try {
    for (const v of readdirSync(clangLib)) {
      const dir = join(clangLib, v);
      if (existsSync(join(dir, 'include', 'stddef.h'))) return ['-resource-dir', dir];
    }
  } catch {
    /* 非打包环境忽略 */
  }
  return [];
}

/**
 * 驱动 clang 生成完整 AST JSON（`-ast-dump=json`）。
 * 这是"符号全量发现 + 直接调用边"的数据来源。
 */
export async function runAstDump(
  cc: ResolvedCommand,
  config: ClangConfig,
): Promise<RunResult> {
  const args = [
    ...resourceDirArgs(),
    ...cc.flags,
    '-fsyntax-only',
    '-Xclang',
    '-ast-dump=json',
    '-fno-color-diagnostics',
    cc.file,
  ];
  return exec(config.clang, args, { cwd: cc.directory });
}

/** 定位 libclang 抽取器二进制（LUOSHU_HOME 优先，回退相对本模块：../native/luoshu-extract） */
export function findExtractor(): string {
  const candidates: string[] = [];
  if (process.env.LUOSHU_HOME) candidates.push(join(process.env.LUOSHU_HOME, 'native', 'luoshu-extract'));
  candidates.push(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'luoshu-extract'));
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('未找到 libclang 抽取器 luoshu-extract，请先运行 .dev/build-extract.sh 编译');
}

/**
 * 驱动 libclang 抽取器：只抽取 projectRoot 内的符号与调用边，
 * 输出与 parseAstJson 相同形状的 PartialIndex JSON。避免 `-ast-dump=json`
 * 在内核等大项目上的 1.6GB/文件内存爆炸。
 */
export async function runExtract(
  cc: ResolvedCommand,
  config: ClangConfig,
  projectRoot: string,
): Promise<RunResult> {
  const extractor = findExtractor();
  const args = [
    '--project-root',
    projectRoot,
    cc.file,
    '--',
    ...resourceDirArgs(),
    ...cc.flags,
  ];
  return exec(extractor, args, { cwd: cc.directory });
}

/**
 * 驱动 clang 生成 LLVM bitcode（供 SVF 指针分析）。
 */
export async function runEmitBitcode(
  cc: ResolvedCommand,
  config: ClangConfig,
  index: number,
): Promise<{ bcPath: string; result: RunResult }> {
  const bcPath = join(config.workDir, `tu-${index}.bc`);
  mkdirSync(dirname(bcPath), { recursive: true });
  const args = [
    ...cc.flags,
    '-emit-llvm',
    '-c',
    '-g0',
    '-O0',
    '-fno-color-diagnostics',
    '-o',
    bcPath,
    cc.file,
  ];
  const result = await exec(config.clang, args, { cwd: cc.directory });
  return { bcPath, result };
}

/** 运行 llvm-link 将多个 bitcode 链接为全程序 bitcode */
export async function runLlvmLink(bcPaths: string[], outPath: string): Promise<RunResult> {
  return exec('llvm-link-18', [...bcPaths, '-o', outPath], {});
}

export async function clangVersion(clang: string): Promise<string> {
  const r = await exec(clang, ['--version'], {});
  return (r.stdout.split('\n')[0] ?? r.stderr.split('\n')[0] ?? '').trim();
}

export async function llvmConfigVersion(): Promise<string> {
  const r = await exec('llvm-config-18', ['--version'], {});
  return r.stdout.trim();
}

/** 检查 clang/llvm 是否可用 */
export async function checkToolchain(clang: string): Promise<{ ok: boolean; detail: string }> {
  const v = await clangVersion(clang).catch((e) => (e as Error).message);
  if (!v || !/clang version/.test(v)) {
    return { ok: false, detail: `clang 不可用: ${v}` };
  }
  const lv = await llvmConfigVersion().catch(() => '');
  return { ok: true, detail: `${v}${lv ? ' / LLVM ' + lv : ''}` };
}

function exec(
  bin: string,
  args: string[],
  opts: { cwd?: string },
): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => {
      resolvePromise({ exitCode: null, stdout, stderr, error: err.message });
    });
    child.on('close', (code, signal) => {
      resolvePromise({ exitCode: code, stdout, stderr, signal });
    });
  });
}
