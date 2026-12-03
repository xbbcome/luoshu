/**
 * 洛书 · 间接边噪声过滤规则（R-07）
 *
 * tracepoint / static-call / 编译器生成符号会在 SVF 桥接结果里形成大量
 * 「看起来像调用边、实际是 instrumentation」的边（rxrpc 基线 120/121）。
 * 这些符号的前缀是稳定的，可按前缀过滤；规则集中在这里，测试与文档共用。
 */

/** 噪声符号名前缀（SVF 桥接输出的 LLVM 函数名，可能带 Itanium 修饰） */
export const NOISE_PREFIXES: readonly string[] = [
  '__SCT__tp_func_',
  '__SCT__tp_',
  '__do_trace_',
  'trace_',
  'traceiter_',
  '__probestub_',
  'perf_',
  '__check_',
  '__compiletime_assert_',
  '__UNIQUE_ID_',
];

/** 去掉内部链接后缀（如 `foo.c.1`）后，判断函数名是否属于噪声符号 */
export function isNoiseSymbol(rawName: string): boolean {
  if (!rawName) return false;
  const name = rawName.replace(/\.\d+$/, '');
  return NOISE_PREFIXES.some((p) => name.startsWith(p));
}
