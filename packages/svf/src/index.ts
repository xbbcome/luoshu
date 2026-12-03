/**
 * 洛书 · SVF 桥接层
 * 通过 Andersen 指针分析（WPA 全程序）解析函数指针/间接调用，
 * 产出 kind=indirect-svf 的调用边，补齐调用链的"完整性"诉求。
 *
 * 流程：bitcode(clang -emit-llvm) -> llvm-link -> svf-bridge(Andersen) -> 边映射。
 */
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CallEdge, Symbol, UnresolvedCall } from '@luoshu/core';
import {
  runEmitBitcode,
  runLlvmLink,
  type ClangConfig,
  type ResolvedCommand,
} from '@luoshu/clang';
import { spawn } from 'node:child_process';
import { isNoiseSymbol } from './noise.js';

export interface BridgeEdge {
  caller: string; // LLVM 函数名（Itanium mangled）
  callee: string;
}

/** SVF 分析结果：边 + 桥接侧未能落成边的调用点（C-01）+ 噪声过滤计数（R-07） */
export interface SvfAnalysisResult {
  edges: CallEdge[];
  unresolvedCalls: UnresolvedCall[];
  /** 命中噪声规则、未物化为边的桥接边数量（R-07；对应条目仍记入 unresolvedCalls） */
  filteredNoise: number;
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
): Promise<SvfAnalysisResult> {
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

/**
 * 把桥接边映射为 CodeGraph 的 CallEdge，并把映射失败/歧义的调用点记入
 * unresolvedCalls（C-01：不静默丢弃）。
 */
export function mapEdges(raw: BridgeEdge[], symbols: Record<string, Symbol>): SvfAnalysisResult {
  const byMangled = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const [usr, sym] of Object.entries(symbols)) {
    if (sym.mangledName) byMangled.set(sym.mangledName, usr);
    const arr = byName.get(sym.name) ?? [];
    arr.push(usr);
    byName.set(sym.name, arr);
  }
  const resolveUsr = (n: string): { usr?: string; ambiguous?: boolean } => {
    const stripped = n.replace(/\.\d+$/, ''); // 内部链接函数后缀
    const mangled = byMangled.get(n) ?? byMangled.get(stripped);
    if (mangled) return { usr: mangled };
    const named = byName.get(n) ?? byName.get(stripped);
    if (!named || named.length === 0) return {};
    if (named.length > 1) return { ambiguous: true };
    return { usr: named[0] };
  };
  const out: CallEdge[] = [];
  const unresolvedCalls: UnresolvedCall[] = [];
  let filteredNoise = 0;
  for (const e of raw) {
    // R-07：tracepoint/编译器生成符号不物化为调用边，但保留记录（不静默吞数据）
    if (isNoiseSymbol(e.caller) || isNoiseSymbol(e.callee)) {
      filteredNoise++;
      unresolvedCalls.push({
        siteFile: '',
        siteLine: 0,
        siteCol: 0,
        calleeRaw: `${e.caller} -> ${e.callee}`,
        reason: 'svf-unmatched',
        confidence: 'low',
      });
      continue;
    }
    const caller = resolveUsr(e.caller);
    const callee = resolveUsr(e.callee);
    if (caller.ambiguous || callee.ambiguous) {
      unresolvedCalls.push({
        siteFile: '',
        siteLine: 0,
        siteCol: 0,
        callerUsr: caller.usr,
        calleeRaw: `${e.caller} -> ${e.callee}`,
        reason: 'ambiguous-name',
        confidence: 'low',
      });
      continue;
    }
    if (!caller.usr) {
      // 调用方不在本图谱（跨 TU 不可见/系统函数）
      unresolvedCalls.push({
        siteFile: '',
        siteLine: 0,
        siteCol: 0,
        calleeRaw: `${e.caller} -> ${e.callee}`,
        reason: 'cross-tu-unavailable',
        confidence: 'low',
      });
      continue;
    }
    if (!callee.usr) {
      unresolvedCalls.push({
        siteFile: '',
        siteLine: 0,
        siteCol: 0,
        callerUsr: caller.usr,
        calleeRaw: e.callee,
        reason: 'svf-unmatched',
        confidence: 'low',
      });
      continue;
    }
    if (caller.usr === callee.usr) continue;
    out.push({
      callerUsr: caller.usr,
      calleeUsr: callee.usr,
      kind: 'indirect-svf',
      callSite: { file: '', line: 0, col: 0 },
      confidence: 'low',
      pointsToSet: [callee.usr],
    });
  }
  return { edges: out, unresolvedCalls, filteredNoise };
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
