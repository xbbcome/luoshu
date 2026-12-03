/**
 * R-04a 测试：语法错误 TU 不能被静默记为 ok。
 * - native 抽取器：libclang 在 KeepGoing 下错误不终止解析，必须靠 clang_getNumDiagnostics
 *   采集 Error/Fatal，输出 status=parse-error 与诊断摘要（文件/行/列/消息）。
 * - AST 回退：clang 本身对语法错误返回非 0，由 index 记为 parse-error。
 * - 正常 TU 保持 status=ok、无诊断。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runAstDump, runExtract, type ClangConfig } from '../../clang/src/index.js';

const root = resolve(import.meta.dirname, '../..');
const fixtureDir = resolve(import.meta.dirname, 'fixtures');
const config: ClangConfig = {
  clang: 'clang-18',
  workDir: resolve(import.meta.dirname, '..', '.tmp'),
};

interface DiagnosticLike {
  severity: number;
  file?: string;
  line?: number;
  col?: number;
  message: string;
}

interface RawExtract {
  status?: string;
  diagnostics?: DiagnosticLike[];
}

function fixture(name: string): string {
  return resolve(fixtureDir, name);
}

test('R-04a：native 抽取器对语法错误 TU 输出 parse-error 与诊断摘要', async () => {
  const r = await runExtract(
    { file: fixture('diagnostics_bad.c'), directory: root, flags: ['-std=c11'] },
    config,
    root,
  );
  assert.equal(r.exitCode, 0, `抽取器应以 0 退出（KeepGoing 不终止解析），stderr: ${r.stderr}`);
  const raw = JSON.parse(r.stdout) as RawExtract;
  assert.equal(raw.status, 'parse-error');
  const diags = raw.diagnostics ?? [];
  assert.ok(diags.length >= 1, '应至少采集到一条错误诊断');
  const d = diags[0]!;
  assert.ok(d.message.length > 0, '诊断摘要不能为空');
  assert.ok((d.file ?? '').endsWith('diagnostics_bad.c'), `诊断文件应为夹具，实际 ${d.file}`);
  assert.ok((d.line ?? 0) >= 1 && (d.col ?? 0) >= 1, '诊断应带行列号');
});

test('R-04a：正常 TU 保持 status=ok 且无诊断（不误报）', async () => {
  const r = await runExtract(
    { file: fixture('diagnostics_good.c'), directory: root, flags: ['-std=c11'] },
    config,
    root,
  );
  assert.equal(r.exitCode, 0, `抽取器失败: ${r.stderr}`);
  const raw = JSON.parse(r.stdout) as RawExtract;
  assert.equal(raw.status, 'ok');
  assert.deepEqual(raw.diagnostics, []);
});

test('R-04a：AST 回退路径对语法错误 TU 返回非 0（由 index 记为 parse-error）', async () => {
  const r = await runAstDump(
    { file: fixture('diagnostics_bad.c'), directory: root, flags: ['-std=c11'] },
    config,
  );
  assert.ok(r.exitCode !== 0, `clang -ast-dump 对语法错误应返回非 0，实际 ${r.exitCode}`);
  assert.match(r.stderr, /error:/, 'stderr 应包含错误诊断');
});
