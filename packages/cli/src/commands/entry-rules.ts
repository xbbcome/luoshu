/**
 * C-06：入口点规则引擎。
 *
 * 规则来源与优先级（先到先得，同一函数只保留优先级最高的一条）：
 *   1. `luoshu.entries.json` 的 entries（显式配置，最高优先级）
 *   2. main / wmain / WinMain（进程入口）
 *   3. 操作表注册（全局/静态变量初始化器里出现函数地址，抽取器以 entryHint 提供）
 *   4. 导出符号（`__UNIQUE_ID_addressable_<name>_<n>` 形态，内核 EXPORT_SYMBOL 的编译产物）
 *   5. 命名约定（test_* / _start，来自配置或内置默认，最低置信度）
 *
 * 外部调用者：对没有任何调用边指向的入口函数，补一条 callerUsr=`<external>` 的
 * external-entry 占位边（代表进程外/子系统外的调用者），不参与普通查询的默认展示。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CallEdge, EdgeConfidence, EntryKind, EntryPoint, Symbol } from '@luoshu/core';

/** 抽取器产出的「疑似操作表注册」提示 */
export interface EntryHint {
  /** 被注册函数的 USR（抽取器能解析到符号时提供） */
  funcUsr?: string;
  /** 被注册函数名（USR 缺失时的回退） */
  funcName?: string;
  /** 操作表变量的 USR（可选） */
  tableUsr?: string;
  /** 操作表变量名 */
  tableName?: string;
  /** 表内字段名（如 sendmsg/recvmsg/ioctl） */
  field?: string;
  file: string;
  line: number;
}

export interface EntryConfigItem {
  /** 函数名（与 funcUsr 二选一，后者优先） */
  name?: string;
  funcUsr?: string;
  kind?: EntryKind;
}

export interface EntryNamePattern {
  pattern: string;
  kind?: EntryKind;
}

export interface EntryConfig {
  entries?: EntryConfigItem[];
  /** 命中的函数名（或 USR）不视为入口 */
  disable?: string[];
  /** 额外的命名约定（正则字符串） */
  namePatterns?: EntryNamePattern[];
}

export const ENTRY_KINDS: EntryKind[] = [
  'process',
  'syscall',
  'ioctl',
  'netlink',
  'lib-api',
  'exported-symbol',
  'test',
  'user-defined',
];

export const ENTRY_CONFIG_FILE = 'luoshu.entries.json';

const CONFIDENCE_RANK: Record<EdgeConfidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

/** 读取项目根的 luoshu.entries.json；缺失返回空配置，格式错误返回 error（不抛） */
export function readEntryConfig(
  projectRoot: string,
): { config: EntryConfig; error?: string } {
  const path = join(projectRoot, ENTRY_CONFIG_FILE);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { config: {} };
  }
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { config: {}, error: `${ENTRY_CONFIG_FILE} 顶层必须是对象` };
    }
    return { config: raw as EntryConfig };
  } catch (e) {
    return { config: {}, error: `${ENTRY_CONFIG_FILE} 不是合法 JSON: ${(e as Error).message}` };
  }
}

/** 表字段名 → 入口类别（socket 操作表通常归 lib-api；ioctl/netlink 单独归类） */
function fieldKind(field: string | undefined): EntryKind {
  if (!field) return 'lib-api';
  const f = field.toLowerCase();
  if (f.includes('ioctl')) return 'ioctl';
  if (f.includes('netlink')) return 'netlink';
  return 'lib-api';
}

/** 内核 EXPORT_SYMBOL 的编译产物：__UNIQUE_ID_addressable_<name>_<n> */
function exportedName(sym: Symbol): string | null {
  const m = /^__UNIQUE_ID_addressable_(.+)_\d+$/.exec(sym.name);
  return m ? m[1] : null;
}

function addEntry(
  out: Map<string, EntryPoint>,
  symbol: Symbol,
  kind: EntryKind,
  source: string,
  confidence: EdgeConfidence,
): void {
  const existing = out.get(symbol.usr);
  if (existing && CONFIDENCE_RANK[existing.confidence] >= CONFIDENCE_RANK[confidence]) {
    return;
  }
  out.set(symbol.usr, {
    funcUsr: symbol.usr,
    name: symbol.qualifiedName || symbol.name,
    kind,
    source,
    confidence,
    file: symbol.file,
    line: symbol.line,
  });
}

function byName(symbols: Record<string, Symbol>): Map<string, Symbol[]> {
  const map = new Map<string, Symbol[]>();
  for (const s of Object.values(symbols)) {
    if (s.isExternal) continue;
    const list = map.get(s.name);
    if (list) list.push(s);
    else map.set(s.name, [s]);
  }
  return map;
}

/**
 * 按规则解析入口点。hints 来自抽取器（操作表注册），config 来自项目根配置文件。
 */
export function resolveEntryPoints(input: {
  symbols: Record<string, Symbol>;
  hints?: EntryHint[];
  config?: EntryConfig;
}): EntryPoint[] {
  const { symbols, hints = [], config = {} } = input;
  const out = new Map<string, EntryPoint>();
  const disabled = new Set(config.disable ?? []);
  const isDisabled = (s: Symbol) => disabled.has(s.usr) || disabled.has(s.name);
  const names = byName(symbols);

  // 1. 显式配置
  for (const item of config.entries ?? []) {
    const candidates = item.funcUsr
      ? symbols[item.funcUsr]
        ? [symbols[item.funcUsr]]
        : []
      : item.name
        ? (names.get(item.name) ?? [])
        : [];
    for (const s of candidates) {
      if (isDisabled(s)) continue;
      addEntry(out, s, item.kind ?? 'user-defined', `config:${item.name ?? item.funcUsr}`, 'high');
    }
  }

  // 2. 进程入口
  for (const s of Object.values(symbols)) {
    if (s.isExternal) continue;
    if (s.kind === 'Function' && (s.name === 'main' || s.name === 'wmain' || s.name === 'WinMain')) {
      if (isDisabled(s)) continue;
      addEntry(out, s, 'process', 'main', 'high');
    }
  }

  // 3. 操作表注册（抽取器提示）
  for (const h of hints) {
    let s: Symbol | undefined = h.funcUsr ? symbols[h.funcUsr] : undefined;
    if (!s && h.funcName) {
      const list = names.get(h.funcName) ?? [];
      if (list.length === 1) s = list[0];
    }
    if (!s || s.isExternal || isDisabled(s)) continue;
    const src = `op-table:${h.tableName ?? '?'}${h.field ? '.' + h.field : ''}`;
    addEntry(out, s, fieldKind(h.field), src, 'medium');
  }

  // 4. 导出符号（EXPORT_SYMBOL 生成的别名）
  for (const s of Object.values(symbols)) {
    const exported = exportedName(s);
    if (!exported) continue;
    const list = names.get(exported) ?? [];
    if (list.length !== 1) continue;
    const target = list[0];
    if (isDisabled(target)) continue;
    addEntry(out, target, 'exported-symbol', 'exported-symbol', 'high');
  }

  // 5. 命名约定
  const patterns: EntryNamePattern[] = [
    ...(config.namePatterns ?? []),
    { pattern: '^test_', kind: 'test' },
  ];
  for (const p of patterns) {
    let re: RegExp;
    try {
      re = new RegExp(p.pattern);
    } catch {
      continue;
    }
    for (const s of Object.values(symbols)) {
      if (s.isExternal || s.kind !== 'Function' || isDisabled(s)) continue;
      if (!re.test(s.name)) continue;
      addEntry(out, s, p.kind ?? 'test', `name-pattern:${p.pattern}`, 'low');
    }
  }

  return [...out.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
  );
}

/** 对无入边的入口补 `<external>` 占位边；已有外部边的入口跳过 */
export function externalEntryEdges(
  callEdges: CallEdge[],
  entries: EntryPoint[],
): CallEdge[] {
  const hasIncoming = new Set<string>();
  const hasExternal = new Set<string>();
  for (const e of callEdges) {
    hasIncoming.add(e.calleeUsr);
    if (e.callerUsr === '<external>') hasExternal.add(e.calleeUsr);
  }
  const out: CallEdge[] = [];
  for (const ep of entries) {
    if (hasIncoming.has(ep.funcUsr) || hasExternal.has(ep.funcUsr)) continue;
    out.push({
      callerUsr: '<external>',
      calleeUsr: ep.funcUsr,
      kind: 'external-entry',
      callSite: { file: ep.file ?? '', line: ep.line ?? 0, col: 0 },
      confidence: ep.confidence,
    });
  }
  return out;
}
