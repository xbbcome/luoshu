#!/usr/bin/env node
/**
 * 在 rxrpc 语料上做一次完整 index，并跑一组基础查询，把原始输出保存到临时目录。
 *
 * 用法：
 *   node scripts/bench/index-rxrpc.mjs                      # 默认语料 D:\code-space\rxrpc
 *   node scripts/bench/index-rxrpc.mjs --corpus D:\code-space\rxrpc
 *   node scripts/bench/index-rxrpc.mjs --svf                # 额外启用 SVF 间接调用解析
 *   LUOSHU_BENCH_REPO=D:\code-space\luoshu-code-ds-base node scripts/bench/index-rxrpc.mjs
 *       # 指定在哪个仓库副本里跑 CLI（默认脚本所在仓库）
 *
 * 注意（基线版本 95d31e5 的 CLI 限制）：
 *   - index 支持 --name，但查询命令只读 <project>/.luoshu/default.graph.db，
 *     所以这里统一使用默认图谱名，不传 --name。
 *
 * 产物：
 *   %TEMP%\luoshu-bench\<时间戳>\<命令>.log  原始输出（报告里会引用这些文件名）
 *   <corpus>\.luoshu\default.graph.db        图谱
 */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliRun, parseArgs, toWslPath, REPO_DIR, DEFAULT_CORPUS } from './lib.mjs';

const argv = process.argv.slice(2);
const args = parseArgs(argv, {
  corpus: DEFAULT_CORPUS,
  clang: '/usr/bin/clang-18',
  svf: false,
});
if (args.help) {
  console.log('用法: node scripts/bench/index-rxrpc.mjs [--corpus D:\\code-space\\rxrpc] [--svf] [--clang /usr/bin/clang-18]');
  process.exit(0);
}

const corpus = args.corpus;
const ccPath = join(corpus, 'compile_commands.json');
if (!existsSync(ccPath)) {
  console.error(`[bench] 找不到编译数据库: ${ccPath}`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logDir = join(tmpdir(), 'luoshu-bench', stamp);
mkdirSync(logDir, { recursive: true });

function run(label, cliArgs, { timeout = 0, echo = true } = {}) {
  const started = Date.now();
  const r = cliRun(cliArgs, { timeout });
  const ms = Date.now() - started;
  const text = `$ node node_modules/tsx/dist/cli.mjs packages/cli/src/main.ts ${cliArgs.join(' ')}\n[exit ${r.code}  ${(ms / 1000).toFixed(1)}s]\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`;
  writeFileSync(join(logDir, `${label}.log`), text, 'utf8');
  if (echo) {
    const first = r.stdout.split('\n').filter(Boolean).slice(0, 6).join('\n');
    console.log(`[bench] ${label}: exit=${r.code} ${(ms / 1000).toFixed(1)}s`);
    if (first) console.log(first);
    if (r.stderr.trim()) console.log(`  stderr: ${r.stderr.trim().split('\n')[0]}`);
  }
  return { ...r, ms };
}

console.log(`[bench] 仓库副本: ${REPO_DIR}`);
console.log(`[bench] 语料: ${corpus} -> ${toWslPath(corpus)}`);
console.log(`[bench] 日志目录: ${logDir}`);
console.log(`[bench] SVF: ${args.svf ? '开启' : '关闭'}`);

const indexArgs = ['index', toWslPath(corpus), '--clang', args.clang];
if (args.svf) indexArgs.push('--svf');
const index = run('index', indexArgs);

// 基础查询：stats / symbols / callees / reach（均读取默认图谱名）
const queries = [];
queries.push(['stats', run('stats', ['stats', toWslPath(corpus)], { timeout: 120000 })]);

// 从 symbols 输出里找一个函数名，用来跑 callees / reach
let funcName = null;
const sym = run('symbols', ['symbols', toWslPath(corpus), '--kind', 'Function', '--limit', '5'], {
  timeout: 120000,
});
const first = /(?:^|\n)Function\s+(\S+)/.exec(sym.stdout);
funcName = first ? first[1] : null;

if (funcName) {
  queries.push(['callees', run('callees', ['callees', toWslPath(corpus), funcName, '--limit', '10'], { timeout: 120000 })]);
  queries.push(['reach', run('reach', ['reach', toWslPath(corpus), funcName], { timeout: 120000 })]);
} else {
  console.log('[bench] 没能从 symbols 输出里找到函数名，跳过 callees/reach');
}

const dbPath = join(corpus, '.luoshu', 'default.graph.db');
const summary = {
  repo: REPO_DIR,
  corpus,
  svf: Boolean(args.svf),
  clang: args.clang,
  logDir,
  dbPath,
  exists: existsSync(dbPath),
  index: { code: index.code, seconds: +(index.ms / 1000).toFixed(1) },
  queries: Object.fromEntries(queries.map(([k, v]) => [k, { code: v.code, seconds: +(v.ms / 1000).toFixed(1) }])),
  functionSampled: funcName,
};
writeFileSync(join(logDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log('\n[bench] summary.json');
console.log(JSON.stringify(summary, null, 2));
console.log(`\n[bench] 全部日志: ${logDir}`);
process.exit(index.code === 0 && existsSync(dbPath) ? 0 : 1);
