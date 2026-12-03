import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadGraph } from './commands/load.js';
import { runIndex } from './commands/index-cmd.js';
import { runQuery } from './commands/query-cmd.js';
import { runToolchain } from './commands/toolchain-cmd.js';
import { errorPayload, writeJson } from './commands/json-format.js';

export interface CmdContext {
  projectRoot: string;
  indexName: string;
  clang?: string;
}

function usage(): string {
  return `洛书 · C/C++ 代码图谱工具

用法:
  luoshu index <project> [--svf] [--headers] [--clang <path>] [--name <n>]
      构建代码图谱（符号 + 调用链）。--svf 启用 SVF 指针分析解析间接调用；
      --headers 额外把 .h/.inl 头文件作为翻译单元索引（纯头文件库自动启用）。
  luoshu symbols <project> [--kind <k>] [--name <n>] [--limit <n>] [--system]
      列出符号（全量发现结果）。默认隐藏外部/系统符号，--system 显示。
  luoshu callees <project> <function> [--kinds direct,virtual-cha,indirect-svf] [--system] [--same-tu]
      列出某函数直接调用了谁。--system 含外部/系统调用；--same-tu 只看同一文件内调用。
  luoshu callers <project> <function> [--kinds ...] [--system] [--same-tu]
      列出谁调用了某函数。
  luoshu chain <project> <from> <to> [--kinds ...] [--max-depth N] [--limit N] [--system] [--same-tu]
      列出 from -> to 的全部调用路径。
  luoshu reach <project> <function> [--kinds ...] [--system] [--same-tu]
      列出某函数可达的全部函数。
  luoshu stats <project>
      图谱统计。
  luoshu toolchain
      检查 clang/llvm/svf 工具链是否可用。

所有查询命令（symbols/callees/callers/chain/reach/stats）支持：
  --json     stdout 输出一个 JSON 对象（schema_version=1）
  --ndjson   stdout 每行一个 JSON 对象

<function> 可为函数名、全限定名或 USR。
`;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'index':
      return runIndex(rest);
    case 'symbols':
    case 'callees':
    case 'callers':
    case 'chain':
    case 'reach':
    case 'stats':
      return runQuery(cmd, rest);
    case 'toolchain':
      return runToolchain();
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      process.stdout.write(usage());
      return 0;
    default: {
      const message = `未知命令: ${cmd ?? ''}`;
      if (rest.includes('--json') || rest.includes('--ndjson')) {
        writeJson(errorPayload(cmd ?? 'unknown', 'usage_error', message));
        process.stderr.write(`错误: ${message}\n`);
      } else {
        process.stderr.write(`${message}\n\n${usage()}`);
      }
      return 2;
    }
  }
}

/** 解析项目路径参数（第一个非 flag 参数） */
export function parseProjectArg(args: string[]): { projectRoot: string; rest: string[] } {
  let projectRoot = '.';
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-') && projectRoot === '.') {
      projectRoot = args[i];
    } else {
      rest.push(args[i]);
    }
  }
  return { projectRoot: resolve(projectRoot), rest };
}

/** 不带值的布尔 flag（R-02：避免 --json/--ndjson 吞掉后面的位置参数） */
const BOOLEAN_FLAGS = new Set(['json', 'ndjson', 'system', 'same-tu', 'svf', 'headers']);

export function parseFlags(args: string[]): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = BOOLEAN_FLAGS.has(key)
        ? 'true'
        : args[i + 1] && !args[i + 1].startsWith('--')
          ? args[++i]
          : 'true';
      push(flags, key, val);
    }
  }
  return flags;
}

function push(m: Map<string, string[]>, k: string, v: string) {
  let arr = m.get(k);
  if (!arr) m.set(k, (arr = []));
  arr.push(v);
}

// CLI 入口：作为主模块直接运行时执行
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const code = await main(process.argv.slice(2));
  if (code) process.exitCode = code;
}
