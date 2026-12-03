import { readFileSync } from 'node:fs';

export interface CompileCommand {
  directory: string;
  file: string;
  arguments?: string[];
  command?: string;
  output?: string;
}

/** 编译数据库条目解析结果 */
export interface ResolvedCommand {
  /** 源文件绝对路径 */
  file: string;
  /** 工作目录 */
  directory: string;
  /** 过滤后的编译 flags（可喂给 clang） */
  flags: string[];
  /** 头文件模式：该条目是 .h/.inl 等头文件被当作 TU 解析（`-x *-header`） */
  headerTU?: boolean;
}

/**
 * 解析 compile_commands.json（CMake `CMAKE_EXPORT_COMPILE_COMMANDS` 或 bear 生成）。
 * 返回 file -> 编译参数 的映射。
 */
export function parseCompileCommands(jsonPath: string): Map<string, ResolvedCommand> {
  const raw = readFileSync(jsonPath, 'utf-8');
  const list: CompileCommand[] = JSON.parse(raw);
  const map = new Map<string, ResolvedCommand>();
  for (const cc of list) {
    const file = abs(cc.directory, cc.file);
    const flags = cc.arguments ? cc.arguments.slice() : tokenizeCommand(cc.command ?? '');
    map.set(file, { file, directory: cc.directory, flags: cleanFlags(flags) });
  }
  return map;
}

/** 将 command 字符串按 shell 规则分词（处理引号） */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ' ' || c === '\t' || c === '\n') {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else if (c === '\\' && i + 1 < command.length) {
      cur += command[i + 1];
      i++;
    } else {
      cur += c;
    }
    i++;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

/** 过滤出可复用于 clang 的 flags，去掉编译动作/输出/依赖类 flags */
function cleanFlags(flags: string[]): string[] {
  const out: string[] = [];
  const skipNext = new Set(['-o', '-MF', '-MT', '-MQ', '-include-pch']);
  const dropExact = new Set([
    '-c', '-E', '-S', '-M', '-MM', '-MD', '-MMD', '-MP',
    '--emit-llvm',
  ]);
  let seenCompiler = false;
  for (let i = 0; i < flags.length; i++) {
    let f = flags[i];
    if (skipNext.has(f)) {
      i++; // 跳过其参数
      continue;
    }
    // 跳过 -o<file> 形式
    if (/^-o\S+/.test(f) && f !== '-o') continue;
    if (/^-(MF|MT|MQ)\S+/.test(f)) continue;
    if (dropExact.has(f)) continue;
    if (f.endsWith('.o') || f.endsWith('.obj')) continue;
    if (/^--?$/.test(f)) continue;
    // 跳过编译器可执行文件本身（第一个非 flag 且以常见编译器名结尾）
    if (!seenCompiler && !f.startsWith('-')) {
      const base = f.split(/[\\/]/).pop()!.toLowerCase();
      if (/^(clang(\+\+)?|cc|c\+\+|gcc|g\+\+|.*-clang.*|.*clang(\+\+)?)$/.test(base)) {
        seenCompiler = true;
        continue;
      }
    }
    // 源文件会在后续单独指定，这里先跳过（避免重复/冲突）
    if (!f.startsWith('-') && /\.(c|cc|cpp|cxx|c\+\+|m|mm|i|ii)$/i.test(f)) continue;
    out.push(f);
  }
  return out;
}

function abs(dir: string, file: string): string {
  if (file.startsWith('/')) return file;
  return dir.replace(/\/+$/, '') + '/' + file;
}
