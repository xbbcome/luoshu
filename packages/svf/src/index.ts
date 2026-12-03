/**
 * 洛书 · SVF 桥接层
 * 通过 Andersen 指针分析（WPA 全程序）解析函数指针/间接调用，
 * 产出 kind=indirect-svf 的调用边，补齐调用链的"完整性"诉求。
 *
 * 流程：bitcode(clang -emit-llvm) -> llvm-link -> svf-bridge(Andersen) -> 边映射。
 */
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CallEdge, Symbol } from '@luoshu/core';
import {
  runEmitBitcode,
  runLlvmLink,
  type ClangConfig,
  type ResolvedCommand,
} from '@luoshu/clang';
import { spawn } from 'node:child_process';

interface BridgeEdge {
  caller: string; // LLVM 函数名（Itanium mangled）
  callee: string;
}

const SVF_DIR = resolve(import.meta.dirname, '..', '..', '..', '.dev', 'svf');

/** 定位 svf-bridge 可执行文件（LUOSHU_HOME 优先，回退 .dev/svf 构建目录） */
export function findSvfBridge(): string {
  const candidates: string[] = [];
  if (process.env.LUOSHU_HOME) candidates.push(join(process.env.LUOSHU_HOME, 'svf', 'svf-bridge'));
  candidates.push(join(SVF_DIR, 'build', 'bin', 'svf-bridge'), join(SVF_DIR, 'svf-bridge'));
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`未找到 svf-bridge，请先运行 .dev/setup-svf.sh 构建 SVF`);
}

/** 定位 SVF extapi.bc（LUOSHU_HOME 优先，回退 .dev/svf 构建目录）；找不到返回空串 */
function findExtapiBc(): string {
  const candidates: string[] = [];
  if (process.env.LUOSHU_HOME) candidates.push(join(process.env.LUOSHU_HOME, 'lib', 'extapi.bc'));
  candidates.push(join(SVF_DIR, 'build', 'lib', 'extapi.bc'));
  for (const c of candidates) if (existsSync(c)) return c;
  return '';
}

/**
 * 运行 SVF 指针分析，返回间接调用边。
 * @param entries   编译单元（用于生成 bitcode）
 * @param config    clang 配置
 * @param symbols   已合并的符号表（mangledName -> usr 映射）
 */
export async function runSvfAnalysis(
  entries: ResolvedCommand[],
  config: ClangConfig,
  symbols: Record<string, Symbol>,
): Promise<CallEdge[]> {
  // 1. 生成 bitcode
  const bcPaths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const { bcPath, result } = await runEmitBitcode(entries[i], config, i);
    if (result.exitCode !== 0) {
      throw new Error(`bitcode 生成失败 ${entries[i].file}: ${result.stderr.slice(0, 200)}`);
    }
    bcPaths.push(bcPath);
  }
  // 2. 链接
  const linked = join(config.workDir, 'linked.bc');
  const link = await runLlvmLink(bcPaths, linked);
  if (link.exitCode !== 0) {
    throw new Error(`llvm-link 失败: ${link.stderr.slice(0, 200)}`);
  }
  // 3. 运行桥接（JSON 经 SVF_BRIDGE_OUT 落盘，避免 SVF 日志污染 stdout）
  const bridge = findSvfBridge();
  const extapi = findExtapiBc();
  const outPath = join(config.workDir, 'svf-edges.json');
  const raw = await runBridge(bridge, linked, outPath, extapi);
  const edges = JSON.parse(raw) as BridgeEdge[];
  // 4. 映射 mangled name -> usr
  return mapEdges(edges, symbols);
}

function mapEdges(raw: BridgeEdge[], symbols: Record<string, Symbol>): CallEdge[] {
  const byMangled = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const [usr, sym] of Object.entries(symbols)) {
    if (sym.mangledName) byMangled.set(sym.mangledName, usr);
    if (!byName.has(sym.name)) byName.set(sym.name, usr);
  }
  const resolveUsr = (n: string): string | undefined => {
    const stripped = n.replace(/\.\d+$/, ''); // 内部链接函数后缀
    return byMangled.get(n) ?? byMangled.get(stripped) ?? byName.get(n);
  };
  const out: CallEdge[] = [];
  for (const e of raw) {
    const caller = resolveUsr(e.caller);
    const callee = resolveUsr(e.callee);
    if (!caller || !callee || caller === callee) continue;
    out.push({
      callerUsr: caller,
      calleeUsr: callee,
      kind: 'indirect-svf',
      callSite: { file: '', line: 0, col: 0 },
    });
  }
  return out;
}

function runBridge(bridge: string, bcPath: string, outPath: string, extapi: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const args = extapi ? ['-extapi', extapi, bcPath] : [bcPath];
    const child = spawn(bridge, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, SVF_BRIDGE_OUT: outPath },
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`svf-bridge 退出码 ${code}: ${stderr.slice(0, 300)}`));
      else {
        try {
          resolvePromise(readFileSync(outPath, 'utf8'));
          try { unlinkSync(outPath); } catch { /* 忽略清理失败 */ }
        } catch (err) {
          reject(new Error(`读取 svf-bridge 输出失败: ${String(err)}`));
        }
      }
    });
  });
}
