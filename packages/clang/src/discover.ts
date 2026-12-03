import { existsSync, readdirSync, type Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ResolvedCommand } from './compile-commands.js';

const C_EXT = /\.(c)$/i;
const CXX_EXT = /\.(cpp|cc|cxx|c\+\+)$/i;
const SRC_EXT = /\.(c|cpp|cc|cxx|c\+\+)$/i;
const HEADER_EXT = /\.(h|hpp|hh|hxx|inl|inc)$/i;
/** 可作为独立 TU 解析的头文件（.inc 常被函数体内包含，不单列） */
const TU_HEADER_EXT = /\.(h|hpp|hh|hxx|inl)$/i;

/** 需要跳过的目录 */
const SKIP_DIRS = new Set([
  'node_modules', 'build', 'cmake-build-debug', 'cmake-build-release',
  '.git', '.svn', '.hg', 'dist', 'out', '.luoshu', 'third_party', 'vendor',
]);

/**
 * 无 compile_commands.json 时的启发式发现：
 * 递归扫描源码文件，并为每个文件构造近似的编译参数（include 目录 + 语言标准）。
 * 返回 file -> ResolvedCommand 映射。
 */
export function discoverSources(projectRoot: string): Map<string, ResolvedCommand> {
  const root = resolve(projectRoot);
  const sources = collectSources(root);
  const includeDirs = collectIncludeDirs(root);
  const map = new Map<string, ResolvedCommand>();
  for (const src of sources) {
    const flags = ['-fno-color-diagnostics'];
    for (const d of includeDirs) flags.push('-I', d);
    if (C_EXT.test(src)) flags.push('-std=c11');
    else if (CXX_EXT.test(src)) flags.push('-std=c++17');
    map.set(src, { file: src, directory: root, flags });
  }
  return map;
}

function collectSources(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(p);
      } else if (e.isFile() && SRC_EXT.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root);
  return out;
}

/** 收集含头文件的目录，作为 -I 候选 */
function collectIncludeDirs(root: string): string[] {
  const dirs = new Set<string>([root, join(root, 'include'), join(root, 'src')]);
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let hasHeader = false;
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(p, depth + 1);
      } else if (e.isFile() && HEADER_EXT.test(e.name)) {
        hasHeader = true;
      }
    }
    if (hasHeader) dirs.add(dir);
  };
  walk(root, 0);
  return [...dirs].sort();
}

/**
 * 头文件模式：把 .h/.hpp/.inl 等头文件本身当作翻译单元解析
 * （用 `-x c++-header` / `-x c-header`），用于「纯头文件/.inl 库」或
 * 「.inl 未被任何 TU 包含」的场景。返回 file -> ResolvedCommand。
 */
export function buildHeaderCommands(projectRoot: string): Map<string, ResolvedCommand> {
  const root = resolve(projectRoot);
  const headers = collectHeaderFiles(root);
  const includeDirs = collectIncludeDirs(root);
  const projectLang = detectProjectLanguage(root);
  const map = new Map<string, ResolvedCommand>();
  for (const h of headers) {
    const lang: 'c' | 'c++' = /\.(hpp|hh|hxx)$/i.test(h) ? 'c++' : projectLang;
    map.set(h, buildHeaderCommand(root, h, includeDirs, lang));
  }
  return map;
}

/** 构造单个头文件的解析命令 */
export function buildHeaderCommand(
  root: string,
  file: string,
  includeDirs: string[],
  lang: 'c' | 'c++',
): ResolvedCommand {
  const flags = ['-fno-color-diagnostics'];
  for (const d of includeDirs) flags.push('-I', d);
  flags.push('-x', lang === 'c++' ? 'c++-header' : 'c-header', lang === 'c++' ? '-std=c++17' : '-std=c11');
  return { file, directory: root, flags, headerTU: true };
}

/** 在 c / c++ 头文件模式之间切换（解析失败时重试另一种语言） */
export function flipHeaderLanguage(flags: string[]): string[] {
  const out = flags.slice();
  for (let i = 0; i < out.length; i++) {
    if (out[i] === 'c++-header') out[i] = 'c-header';
    else if (out[i] === 'c-header') out[i] = 'c++-header';
    else if (out[i] === '-std=c++17') out[i] = '-std=c11';
    else if (out[i] === '-std=c11') out[i] = '-std=c++17';
  }
  return out;
}

/** 判断项目主语言（存在任何 C++ 源/头即视为 C++） */
export function detectProjectLanguage(root: string): 'c' | 'c++' {
  let isCpp = false;
  const walk = (dir: string, depth: number) => {
    if (isCpp || depth > 6) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(p, depth + 1);
        if (isCpp) return;
      } else if (e.isFile() && /\.(cpp|cc|cxx|c\+\+|hpp|hh|hxx)$/i.test(e.name)) {
        isCpp = true;
        return;
      }
    }
  };
  walk(resolve(root), 0);
  return isCpp ? 'c++' : 'c';
}

function collectHeaderFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(p);
      } else if (e.isFile() && TU_HEADER_EXT.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root);
  return out;
}

/** 定位 compile_commands.json */
export function findCompileCommands(projectRoot: string): string | null {
  const candidates = [
    join(projectRoot, 'compile_commands.json'),
    join(projectRoot, 'build', 'compile_commands.json'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}
