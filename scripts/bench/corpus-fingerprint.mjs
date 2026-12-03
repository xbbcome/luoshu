#!/usr/bin/env node
/**
 * 计算语料内容指纹：对 corpus 下全部 .c/.h（递归、按相对路径排序）计算内容 sha256 聚合值。
 *
 * 背景：D:\code-space\rxrpc 是从内核源码树复制出来的独立目录，没有自己的 git 历史，
 * 无法给出真实 git sha。报告 front-matter 的 commit 字段填这个指纹的前 40 位，
 * 并在正文说明它是「内容指纹」而不是 git 提交。QA 可以按同样命令复算核对。
 *
 * 用法：
 *   node scripts/bench/corpus-fingerprint.mjs [--corpus D:\code-space\rxrpc]
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const corpus = arg('corpus', 'D:\\code-space\\rxrpc');

function walk(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(c|h)$/i.test(ent.name)) out.push(p);
  }
  return out;
}

const files = walk(corpus)
  .map((p) => ({ rel: relative(corpus, p).split(sep).join('/'), p }))
  .sort((a, b) => (a.rel < b.rel ? -1 : 1));
const agg = createHash('sha256');
const perFile = [];
for (const f of files) {
  const h = createHash('sha256').update(readFileSync(f.p)).digest('hex');
  agg.update(`${f.rel}\n${h}\n`);
  perFile.push(`${h}  ${f.rel}`);
}
const total = agg.digest('hex');
console.log(`corpus: ${corpus}`);
console.log(`files: ${files.length}`);
console.log(`content-sha256: ${total}`);
console.log(`commit字段取值（前40位）: ${total.slice(0, 40)}`);
if (argv.includes('--verbose')) console.log(perFile.join('\n'));
