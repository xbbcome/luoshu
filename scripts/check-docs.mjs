#!/usr/bin/env node
/**
 * 文档合规校验器（实现口径：docs/engineering/doc-taxonomy.md §7.6）
 *
 * 校验 docs/ 下每篇文档的 YAML front-matter 字段、文件名命名，
 * 以及 docs/README.md 索引对全部受检文档的覆盖情况。
 *
 * 用法：node scripts/check-docs.mjs [仓库根目录]   （默认当前目录）
 *       node scripts/check-docs.mjs --self-test      （跑 q2 专题规则的正/负例夹具）
 * 退出码：全部通过 0；存在任一问题 1。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CATEGORY_PREFIXES = [
  ['docs/requirements/', 'requirements'],
  ['docs/design/', 'design'],
  ['docs/guides/', 'guides'],
  ['docs/delivery/validation/', 'delivery/validation'],
  ['docs/delivery/comparison/', 'delivery/comparison'],
  ['docs/delivery/release/', 'delivery/release'],
  ['docs/architecture/', 'architecture'],
  ['docs/engineering/', 'engineering'],
];

const EXCLUDED_PREFIXES = ['docs/engineering/templates/', 'docs/delivery/archive/'];

const UNIVERSAL_KEYS = ['title', 'status', 'owner', 'reviewers', 'updated', 'scope', 'related', 'supersedes', 'superseded_by'];

const EXTRA_KEYS = {
  requirements: ['quarter', 'baseline'],
  design: ['code'],
  guides: ['cli'],
  'delivery/validation': ['corpus', 'commit', 'toolchain'],
  'delivery/comparison': ['tool', 'version', 'corpus', 'commit'],
  'delivery/release': ['version', 'tag'],
  architecture: ['decides'],
  engineering: [],
};

const STATUSES = ['draft', 'review', 'active', 'superseded', 'archived'];

const FILENAME_RULES = {
  requirements: [/^\d{4}-Q[1-4]\.md$/, /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$/],
  design: [/^[a-z0-9]+(-[a-z0-9]+)*\.md$/],
  guides: [/^[a-z0-9]+(-[a-z0-9]+)*\.md$/],
  'delivery/validation': [/^[a-z0-9]+(-[a-z0-9]+)*\.md$/],
  'delivery/comparison': [/^[a-z0-9]+(-[a-z0-9]+)*-\d+\.\d+\.\d+\.md$/],
  'delivery/release': [/^v\d+\.\d+\.\d+\.md$/],
  architecture: [/^[a-z0-9]+(-[a-z0-9]+)*\.md$/],
  engineering: [/^[a-z0-9]+(-[a-z0-9]+)*\.md$/],
};

/**
 * docs/requirements/q2/ 是 requirements 的「专题子目录」（见 doc-taxonomy §7.6-D）：
 * 类别仍为 requirements，但文件名允许 kebab-case 专题名，不强制季度前缀；
 * 同时保留 requirements 原有两条命名（避免历史文件挪进来被判错）。
 */
const REQUIREMENTS_Q2_PREFIX = 'docs/requirements/q2/';
const REQUIREMENTS_Q2_FILENAME_RULES = [...FILENAME_RULES.requirements, /^[a-z0-9]+(-[a-z0-9]+)*\.md$/];

const problems = [];

function report(file, rule, message) {
  problems.push(`${file}: ${rule} ${message}`);
}

/** 递归收集 docs 下所有 .md（相对仓库根、正斜杠），排除 §7.6 范围外路径。 */
function collectDocs(root) {
  const docsRoot = path.join(root, 'docs');
  if (!fs.existsSync(docsRoot)) {
    report('docs', 'B1', 'docs/ 目录不存在');
    return [];
  }
  const found = [];
  const walk = (absDir) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(absDir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('.')) {
        found.push(rel);
      }
    }
  };
  walk(docsRoot);
  return found
    .filter((rel) => rel !== 'docs/README.md')
    .filter((rel) => !EXCLUDED_PREFIXES.some((p) => rel.startsWith(p)));
}

/** 判断文档类别：返回 { category } 或 { unclassified }。 */
function classify(rel) {
  for (const [prefix, category] of CATEGORY_PREFIXES) {
    if (rel.startsWith(prefix) && rel !== prefix) return { category };
  }
  if (rel.startsWith('docs/') && rel.split('/').length === 2) return { unclassified: 'root' };
  return { unclassified: 'unknown' };
}

/** 取出 --- ... --- 之间的 front-matter 文本；没有则返回 null。 */
function readFrontMatter(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') return null;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return null;
  return lines.slice(1, end);
}

/** 去掉行内注释：引号外的 " #" 之后视为注释。 */
function stripComment(value) {
  let quote = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && i > 0 && /\s/.test(value[i - 1])) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value;
}

function parseScalar(raw) {
  const value = stripComment(raw.trim());
  if (value === '' || value === 'null' || value === '~') return null;
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (inner === '') return [];
    return inner.split(',').map((item) => parseScalar(item));
  }
  return value;
}

/** 极简 YAML 解析：只覆盖 front-matter 用到的标量、内联数组与块列表。 */
function parseFrontMatter(lines) {
  const data = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (raw.trim() === '') {
      const list = [];
      let j = i + 1;
      while (j < lines.length) {
        const item = /^\s+-\s+(.*)$/.exec(lines[j]);
        if (!item) break;
        list.push(parseScalar(item[1]));
        j++;
      }
      data[key] = list.length > 0 ? list : null;
      i = j - 1;
    } else {
      data[key] = parseScalar(raw);
    }
  }
  return data;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function checkValue(file, key, value) {
  switch (key) {
    case 'title':
    case 'scope':
      if (!isNonEmptyString(value)) report(file, 'C2', `${key} 必须为非空字符串`);
      break;
    case 'status':
      if (typeof value !== 'string' || !STATUSES.includes(value)) {
        report(file, 'C2', `status 非法值 ${JSON.stringify(value)}（允许 ${STATUSES.join('|')}）`);
      }
      break;
    case 'owner':
      if (typeof value !== 'string' || !/^[^（）]+（[^（）]+）$/.test(value)) {
        report(file, 'C2', `owner 必须为「姓名（角色）」格式，实际 ${JSON.stringify(value)}`);
      }
      break;
    case 'reviewers':
      if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString)) {
        report(file, 'C2', 'reviewers 必须为非空数组，且每项为非空字符串');
      }
      break;
    case 'updated':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        report(file, 'C2', `updated 必须为 YYYY-MM-DD，实际 ${JSON.stringify(value)}`);
      }
      break;
    case 'related':
      if (!Array.isArray(value) || !value.every(isNonEmptyString)) {
        report(file, 'C2', 'related 必须为数组，且每项为非空字符串');
      }
      break;
    case 'supersedes':
    case 'superseded_by':
      if (value !== null && !(typeof value === 'string' && !value.startsWith('/') && !value.startsWith('./') && value.endsWith('.md'))) {
        report(file, 'C2', `${key} 必须为 null 或相对 docs/ 的 .md 路径，实际 ${JSON.stringify(value)}`);
      }
      break;
    case 'quarter':
      if (typeof value !== 'string' || !/^\d{4}-Q[1-4]$/.test(value)) {
        report(file, 'C2', `quarter 必须匹配 YYYY-Q[1-4]，实际 ${JSON.stringify(value)}`);
      }
      break;
    case 'baseline':
    case 'commit':
      if (typeof value !== 'string' || !/^[0-9a-f]{7,40}$/.test(value)) {
        report(file, 'C2', `${key} 必须为 7–40 位小写十六进制 git sha，实际 ${JSON.stringify(value)}`);
      }
      break;
    case 'version':
      if (typeof value !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(value)) {
        report(file, 'C2', `version 必须匹配 v?MAJOR.MINOR.PATCH，实际 ${JSON.stringify(value)}`);
      }
      break;
    default:
      if (!isNonEmptyString(value)) report(file, 'C2', `${key} 必须为非空字符串`);
  }
}

/** 校验单篇文档的 front-matter 与文件名；返回是否可分类。 */
function checkDoc(root, rel) {
  const abs = path.join(root, rel);
  const text = fs.readFileSync(abs, 'utf8');
  const { category, unclassified } = classify(rel);

  if (unclassified === 'root') report(rel, 'A1', '直接位于 docs/ 根目录，未归入任何类别目录');
  if (unclassified === 'unknown') report(rel, 'A2', '所在目录不在类别映射表中，无法归类');

  const lines = readFrontMatter(text);
  if (lines === null) {
    report(rel, 'C1', '缺少 YAML front-matter（文件开头需以 --- 包裹）');
    return;
  }
  const data = parseFrontMatter(lines);

  if (Object.prototype.hasOwnProperty.call(data, 'category')) {
    report(rel, 'A3', 'front-matter 不得声明 category 字段（类别由目录判定）');
  }

  const required = [...UNIVERSAL_KEYS, ...(category ? EXTRA_KEYS[category] : [])];
  const missing = required.filter((key) => !Object.prototype.hasOwnProperty.call(data, key));
  if (missing.length > 0) report(rel, 'C1', `缺少必需字段: ${missing.join(', ')}`);

  for (const key of required) {
    if (Object.prototype.hasOwnProperty.call(data, key)) checkValue(rel, key, data[key]);
  }

  // C3：status=superseded 时必须写明取代者路径（superseded_by 非空）。
  if (data.status === 'superseded' && (data.superseded_by === undefined || data.superseded_by === null)) {
    report(rel, 'C3', 'status=superseded 但 superseded_by 为空（须写明取代者路径）');
  }

  if (category) {
    const base = path.posix.basename(rel);
    const rules = rel.startsWith(REQUIREMENTS_Q2_PREFIX) ? REQUIREMENTS_Q2_FILENAME_RULES : FILENAME_RULES[category];
    const ok = rules.some((re) => re.test(base));
    if (!ok) report(rel, 'D1', `文件名不符合 ${category} 命名规则: ${base}`);
  }
}

/** 解析 docs/README.md 表格行中的 Markdown 链接。 */
function collectIndex(root) {
  const indexPath = path.join(root, 'docs/README.md');
  if (!fs.existsSync(indexPath)) {
    report('docs/README.md', 'B1', '索引文件不存在（docs/README.md）');
    return null;
  }
  const indexed = [];
  for (const line of fs.readFileSync(indexPath, 'utf8').split(/\r?\n/)) {
    if (!line.trimStart().startsWith('|')) continue;
    const re = /\[[^\]]+\]\(([^)]+\.md)\)/g;
    let match;
    while ((match = re.exec(line)) !== null) indexed.push(match[1].trim());
  }
  return indexed;
}

function normalizeTarget(raw) {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** 执行一次完整校验；返回 { docs, problems }。problems 为模块级收集数组的快照。 */
function runCheck(root) {
  problems.length = 0;
  const docs = collectDocs(root);

  for (const rel of docs) checkDoc(root, rel);

  const indexed = collectIndex(root);
  if (indexed !== null) {
    const valid = [];
    for (const raw of indexed) {
      if (raw.startsWith('/') || raw.startsWith('./')) {
        report('docs/README.md', 'B2', `索引链接不得以 / 或 ./ 开头: ${raw}`);
        continue;
      }
      const normalized = normalizeTarget(raw);
      const targetAbs = path.join(root, 'docs', normalized);
      if (!fs.existsSync(targetAbs) || !fs.statSync(targetAbs).isFile()) {
        report('docs/README.md', 'B2', `索引链接目标不存在: ${normalized}`);
        continue;
      }
      valid.push(normalized);
    }

    const counts = new Map();
    for (const target of valid) counts.set(target, (counts.get(target) ?? 0) + 1);
    for (const [target, count] of counts) {
      if (count > 1) report('docs/README.md', 'B3', `索引条目重复 ${count} 次: ${target}`);
    }

    for (const rel of docs) {
      const relFromDocs = rel.slice('docs/'.length);
      if (!counts.has(relFromDocs)) report(rel, 'B1', '未在 docs/README.md 索引中出现');
    }
  }

  return { docs, problems: [...problems] };
}

/* ------------------------------------------------------------------ */
/* `--self-test`：在系统临时目录构造夹具，覆盖 q2 专题规则的正/负例。     */
/* 夹具用完即删，不写仓库；便于验收人复跑负例。                          */
/* ------------------------------------------------------------------ */

const SELF_TEST_FM = (overrides = {}) => {
  const base = {
    title: '测试文档',
    status: 'draft',
    owner: '玄策（编程）',
    reviewers: '[白砚（验收）]',
    updated: '2026-12-04',
    scope: '测试',
    related: '[]',
    supersedes: 'null',
    superseded_by: 'null',
    quarter: '2027-Q2',
    baseline: 'fb62aea',
  };
  const merged = { ...base, ...overrides };
  return `---\n${Object.entries(merged).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n\n正文\n`;
};

const SELF_TEST_INDEX = (...rows) =>
  '# 索引\n\n| 文档 | 状态 | 负责人 | 更新时间 | 摘要 |\n| --- | --- | --- | --- | --- |\n' + rows.map((t) => `| [测试](${t}) | draft | 玄策 | 2026-12-04 | 测试 |\n`).join('');

const SELF_TEST_CASES = [
  {
    name: 'q2 专题 kebab 命名 + 已索引 → 通过',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/competitors.md'),
      'docs/requirements/q2/competitors.md': SELF_TEST_FM(),
    },
    expect: [],
  },
  {
    name: 'q2 保留季度/日期命名（2027-Q2.md）→ 通过',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/2027-Q2.md'),
      'docs/requirements/q2/2027-Q2.md': SELF_TEST_FM(),
    },
    expect: [],
  },
  {
    name: 'q2 未索引 → B1',
    files: { 'docs/README.md': SELF_TEST_INDEX(), 'docs/requirements/q2/competitors.md': SELF_TEST_FM() },
    expect: ['B1'],
  },
  {
    name: 'q2 缺 front-matter → C1',
    files: { 'docs/README.md': SELF_TEST_INDEX('requirements/q2/competitors.md'), 'docs/requirements/q2/competitors.md': '正文无 front-matter\n' },
    expect: ['C1'],
  },
  {
    name: 'q2 非法 status → C2',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/competitors.md'),
      'docs/requirements/q2/competitors.md': SELF_TEST_FM({ status: 'done' }),
    },
    expect: ['C2'],
  },
  {
    name: 'q2 文件名大写/下划线 → D1',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/BAD_Name.md'),
      'docs/requirements/q2/BAD_Name.md': SELF_TEST_FM(),
    },
    expect: ['D1'],
  },
  {
    name: '非 q2 的 docs/requirements/notes.md 仍报 D1（规则不外溢）',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/notes.md'),
      'docs/requirements/notes.md': SELF_TEST_FM(),
    },
    expect: ['D1'],
  },
  {
    name: 'q2 索引重复 → B3',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/competitors.md', 'requirements/q2/competitors.md'),
      'docs/requirements/q2/competitors.md': SELF_TEST_FM(),
    },
    expect: ['B3'],
  },
  {
    name: 'q2 索引目标不存在 → B2',
    files: {
      'docs/README.md': SELF_TEST_INDEX('requirements/q2/competitors.md', 'requirements/q2/missing.md'),
      'docs/requirements/q2/competitors.md': SELF_TEST_FM(),
    },
    expect: ['B2'],
  },
];

function selfTest() {
  let failed = 0;
  for (const item of SELF_TEST_CASES) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luoshu-docscheck-'));
    try {
      for (const [rel, content] of Object.entries(item.files)) {
        const abs = path.join(root, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
      }
      const found = runCheck(root).problems;
      const rules = [...new Set(found.map((line) => line.split(' ')[1]))].sort();
      const expected = [...new Set(item.expect)].sort();
      const ok = JSON.stringify(rules) === JSON.stringify(expected);
      if (!ok) {
        failed++;
        console.error(`[self-test] FAIL ${item.name}`);
        console.error(`  期望规则 ${expected.join(',') || '(无)'}，实际 ${rules.join(',') || '(无)'}`);
        for (const line of found) console.error(`  ${line}`);
      } else {
        console.log(`[self-test] PASS ${item.name}`);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (failed > 0) {
    console.error(`[self-test] 失败：${failed}/${SELF_TEST_CASES.length}`);
    process.exit(1);
  }
  console.log(`[self-test] 通过：${SELF_TEST_CASES.length}/${SELF_TEST_CASES.length}`);
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }

  const root = path.resolve(process.argv[2] ?? process.cwd());
  const { docs, problems: found } = runCheck(root);

  if (found.length > 0) {
    for (const line of found) console.error(line);
    console.error(`[docs:check] 失败：${found.length} 个问题`);
    process.exit(1);
  }
  console.log(`[docs:check] 通过：${docs.length} 篇受检文档`);
}

main();
