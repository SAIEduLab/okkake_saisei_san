import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AuditFinding {
  category: 'config' | 'source' | 'dist' | 'tests' | 'secrets';
  file: string;
  line: number;
  rule: string;
  detail: string;
}

export interface LexedSegments {
  code: string;
  comments: string;
}

export const REQUIRED_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob:; worker-src 'none'; img-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export const REQUIRED_DOM_IDS = [
  'screen',
  'playback',
  'capture',
  'status',
  'delayBadge',
  'overlay',
  'headline',
  'detail',
  'start',
  'pause',
  'explain',
  'minutes',
  'seconds',
  'audio',
  'cameraName',
  'camera',
  'tech'
] as const;

export const REQUIRED_TS_STRICT_FLAGS = [
  'strict',
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'noUncheckedIndexedAccess',
  'exactOptionalPropertyTypes',
  'noImplicitOverride',
  'noPropertyAccessFromIndexSignature',
  'noFallthroughCasesInSwitch',
  'noImplicitReturns',
  'noUnusedLocals',
  'noUnusedParameters',
  'isolatedModules',
  'verbatimModuleSyntax',
  'erasableSyntaxOnly',
  'noUncheckedSideEffectImports',
  'forceConsistentCasingInFileNames'
] as const;

export const REQUIRED_TS_FALSE_FLAGS = ['allowUnreachableCode', 'allowUnusedLabels', 'skipLibCheck'] as const;

export const FORBIDDEN_TS_OPTIONS = ['alwaysStrict', 'baseUrl', 'outFile', 'ignoreDeprecations'] as const;

export const FORBIDDEN_LOCKFILES = [
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'bun.lock',
  'bun.lockb'
] as const;

export const REQUIRED_OXLINT_PLUGINS = ['typescript', 'unicorn', 'oxc'] as const;

export const REQUIRED_OXLINT_ERROR_RULES = [
  'typescript/no-explicit-any',
  'typescript/ban-ts-comment',
  'typescript/no-non-null-assertion',
  'typescript/no-floating-promises',
  'typescript/no-misused-promises',
  'typescript/no-unsafe-assignment',
  'typescript/no-unsafe-call',
  'typescript/no-unsafe-member-access',
  'typescript/no-unsafe-return',
  'typescript/no-unsafe-argument',
  'typescript/consistent-type-imports',
  'eslint/no-console',
  'eslint/no-debugger',
  'eslint/no-empty',
  'eslint/eqeqeq',
  'eslint/no-eval'
] as const;

export const REQUIRED_TEST_FILES = [
  'tests/pure.test.ts',
  'tests/app.test.ts',
  'tests/audit.test.ts',
  'tests/dist.test.ts',
  'e2e/app.spec.ts'
] as const;

const REQUIRED_SCRIPTS_CHECKS: readonly { key: string; mustContain: string }[] = [
  { key: 'typecheck', mustContain: 'tsc' },
  { key: 'lint', mustContain: 'oxlint' },
  { key: 'build', mustContain: 'scripts/build.ts' },
  { key: 'audit', mustContain: 'scripts/audit.ts' },
  { key: 'test', mustContain: 'vitest' },
  { key: 'test:coverage', mustContain: '--coverage' },
  { key: 'test:e2e', mustContain: 'playwright' }
];

const STRICT_LOWER_BOUND = /^>=\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ALLOWED_CONSOLE_OVERRIDE_FILES = new Set(['scripts/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts']);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'new',
  'await',
  'yield',
  'else',
  'do',
  'instanceof'
]);

const UNARY_NEGATION_KEYWORDS = new Set([
  'return',
  'throw',
  'else',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'new'
]);

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function readPreviousNonSpaceIndex(text: string, index: number): number {
  let pos = index - 1;
  while (pos >= 0 && /\s/.test(text[pos] ?? '')) {
    pos--;
  }
  return pos;
}

function readPreviousWordInfo(text: string, index: number): { word: string; precededByDot: boolean } {
  const end = readPreviousNonSpaceIndex(text, index);
  let start = end;
  while (start >= 0 && isIdentChar(text[start] ?? '')) {
    start--;
  }
  const beforeWord = readPreviousNonSpaceIndex(text, start + 1);
  return {
    word: text.slice(start + 1, end + 1),
    precededByDot: beforeWord >= 0 && text[beforeWord] === '.'
  };
}

function isRegexStart(source: string, slashIndex: number, lastSigChar: string, lastWord: string): boolean {
  if (lastSigChar === '') {
    return true;
  }
  if (lastSigChar === '+' || lastSigChar === '-') {
    const prevIdx = readPreviousNonSpaceIndex(source, slashIndex);
    if (prevIdx > 0 && source[prevIdx - 1] === lastSigChar) {
      return false;
    }
    return true;
  }
  if ('([{,;:?=!&|^~*%<>'.includes(lastSigChar)) {
    return true;
  }
  if (isIdentChar(lastSigChar) && REGEX_PRECEDING_KEYWORDS.has(lastWord)) {
    const wordInfo = readPreviousWordInfo(source, slashIndex);
    return !wordInfo.precededByDot && wordInfo.word === lastWord;
  }
  return false;
}

export function lexTypeScript(source: string): LexedSegments {
  let code = '';
  let comments = '';
  let i = 0;
  let lastSigChar = '';
  let lastWord = '';
  let currentWord = '';
  const templateBraceDepth: number[] = [];

  const pushCodeChar = (ch: string): void => {
    code += ch;
    if (ch === '\n') {
      comments += '\n';
    }
    if (isIdentChar(ch)) {
      currentWord += ch;
      lastSigChar = ch;
      lastWord = currentWord;
    } else {
      if (!/\s/.test(ch)) {
        lastSigChar = ch;
        lastWord = '';
      }
      currentWord = '';
    }
  };

  const pushMasked = (ch: string): void => {
    if (ch === '\n') {
      code += '\n';
      comments += '\n';
    } else {
      code += ' ';
    }
  };

  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    if (ch === '/' && next === '/') {
      code += '  ';
      comments += '//';
      i += 2;
      while (i < source.length && source[i] !== '\n') {
        const c = source[i] ?? '';
        code += ' ';
        comments += c;
        i++;
      }
      currentWord = '';
      continue;
    }

    if (ch === '/' && next === '*') {
      code += '  ';
      comments += '/*';
      i += 2;
      while (i < source.length) {
        const c = source[i] ?? '';
        const n = source[i + 1] ?? '';
        if (c === '*' && n === '/') {
          code += '  ';
          comments += '*/';
          i += 2;
          break;
        }
        code += c === '\n' ? '\n' : ' ';
        comments += c;
        i++;
      }
      currentWord = '';
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      pushMasked(ch);
      i++;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (c === '\\') {
          pushMasked(c);
          i++;
          if (i < source.length) {
            pushMasked(source[i] ?? '');
            i++;
          }
          continue;
        }
        if (c === quote) {
          code += quote;
          i++;
          break;
        }
        pushMasked(c);
        i++;
      }
      lastSigChar = quote;
      lastWord = '';
      currentWord = '';
      continue;
    }

    if (ch === '`') {
      pushMasked(ch);
      i++;
      while (i < source.length) {
        const c = source[i] ?? '';
        const n = source[i + 1] ?? '';
        if (c === '\\') {
          pushMasked(c);
          i++;
          if (i < source.length) {
            pushMasked(source[i] ?? '');
            i++;
          }
          continue;
        }
        if (c === '$' && n === '{') {
          code += '  ';
          i += 2;
          templateBraceDepth.push(0);
          lastSigChar = '{';
          lastWord = '';
          currentWord = '';
          break;
        }
        if (c === '`') {
          code += '`';
          i++;
          lastSigChar = '`';
          lastWord = '';
          currentWord = '';
          break;
        }
        pushMasked(c);
        i++;
      }
      continue;
    }

    if (ch === '{' && templateBraceDepth.length > 0) {
      const top = templateBraceDepth[templateBraceDepth.length - 1] ?? 0;
      templateBraceDepth[templateBraceDepth.length - 1] = top + 1;
      pushCodeChar(ch);
      i++;
      continue;
    }

    if (ch === '}' && templateBraceDepth.length > 0) {
      const top = templateBraceDepth[templateBraceDepth.length - 1] ?? 0;
      if (top === 0) {
        templateBraceDepth.pop();
        code += ' ';
        i++;
        while (i < source.length) {
          const c = source[i] ?? '';
          const n = source[i + 1] ?? '';
          if (c === '\\') {
            pushMasked(c);
            i++;
            if (i < source.length) {
              pushMasked(source[i] ?? '');
              i++;
            }
            continue;
          }
          if (c === '$' && n === '{') {
            code += '  ';
            i += 2;
            templateBraceDepth.push(0);
            lastSigChar = '{';
            lastWord = '';
            currentWord = '';
            break;
          }
          if (c === '`') {
            code += '`';
            i++;
            lastSigChar = '`';
            lastWord = '';
            currentWord = '';
            break;
          }
          pushMasked(c);
          i++;
        }
        continue;
      }
      templateBraceDepth[templateBraceDepth.length - 1] = top - 1;
      pushCodeChar(ch);
      i++;
      continue;
    }

    if (ch === '/' && isRegexStart(source, i, lastSigChar, lastWord)) {
      pushMasked(ch);
      i++;
      let inClass = false;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (c === '\n') {
          pushCodeChar(c);
          i++;
          break;
        }
        if (c === '\\') {
          pushMasked(c);
          i++;
          if (i < source.length && source[i] !== '\n') {
            pushMasked(source[i] ?? '');
            i++;
          }
          continue;
        }
        if (c === '[') {
          inClass = true;
        } else if (c === ']') {
          inClass = false;
        } else if (c === '/' && !inClass) {
          pushMasked(c);
          i++;
          while (i < source.length && /[a-z]/i.test(source[i] ?? '')) {
            pushMasked(source[i] ?? '');
            i++;
          }
          break;
        }
        pushMasked(c);
        i++;
      }
      lastSigChar = '/';
      lastWord = '';
      currentWord = '';
      continue;
    }

    pushCodeChar(ch);
    i++;
  }

  return { code, comments };
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
    }
  }
  return line;
}

function findMatches(
  findings: AuditFinding[],
  category: AuditFinding['category'],
  file: string,
  text: string,
  pattern: RegExp,
  rule: string,
  detail: string
): void {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    findings.push({
      category,
      file,
      line: lineNumberAt(text, match.index),
      rule,
      detail
    });
    match = regex.exec(text);
  }
}

export function auditSourceText(file: string, source: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const normalized = file.replaceAll('\\', '/');
  const isSrc = normalized.startsWith('src/');
  const isTest = normalized.startsWith('tests/') || normalized.startsWith('e2e/');
  const lexed = lexTypeScript(source);

  findMatches(findings, 'source', normalized, lexed.code, /\bany\b/g, 'no-any', 'any キーワードの使用は全面禁止です。');
  findMatches(
    findings,
    'source',
    normalized,
    lexed.code,
    /\bas\s+(?:unknown|never|\{\s*\})(?:\s*\|\s*(?:undefined|null))?\s*\)?\s*as\b/g,
    'no-double-assertion',
    '危険な二重型アサーションは禁止です。'
  );

  const nonNullRegex = /([A-Za-z0-9_$)\]"'`])\s*!(?![=])/g;
  let bangMatch: RegExpExecArray | null = nonNullRegex.exec(lexed.code);
  while (bangMatch !== null) {
    const bangIndex = bangMatch.index + bangMatch[0].length - 1;
    const prevInfo = readPreviousWordInfo(lexed.code, bangIndex);
    const isUnaryKeyword = !prevInfo.precededByDot && UNARY_NEGATION_KEYWORDS.has(prevInfo.word);
    if (!isUnaryKeyword) {
      findings.push({
        category: 'source',
        file: normalized,
        line: lineNumberAt(lexed.code, bangIndex),
        rule: 'no-non-null-assertion',
        detail: '非 null アサーション (!) は禁止です。'
      });
    }
    bangMatch = nonNullRegex.exec(lexed.code);
  }

  findMatches(findings, 'source', normalized, lexed.code, /\beval\s*\(/g, 'no-eval', 'eval() の使用は禁止です。');
  findMatches(findings, 'source', normalized, lexed.code, /\bFunction\s*\(/g, 'no-function-constructor', 'Function() の使用は禁止です。');
  findMatches(findings, 'source', normalized, lexed.code, /\binnerHTML\b/g, 'no-inner-html', 'innerHTML の使用は禁止です。');
  findMatches(findings, 'source', normalized, lexed.code, /\bouterHTML\b/g, 'no-outer-html', 'outerHTML の使用は禁止です。');
  findMatches(findings, 'source', normalized, lexed.code, /\binsertAdjacentHTML\b/g, 'no-insert-adjacent-html', 'insertAdjacentHTML の使用は禁止です。');
  findMatches(findings, 'source', normalized, lexed.code, /document\.write\b/g, 'no-document-write', 'document.write の使用は禁止です。');
  findMatches(
    findings,
    'source',
    normalized,
    source,
    /\[\s*['"](?:innerHTML|outerHTML|write)['"]\s*\]/g,
    'no-bracket-dangerous-dom',
    'ブラケット記法での危険な DOM 操作は禁止です。'
  );
  findMatches(
    findings,
    'source',
    normalized,
    lexed.code,
    /\bcatch\s*(?:\([^)]*\))?\s*\{\s*;?\s*\}/g,
    'no-empty-catch',
    '空 catch ブロックは禁止です。ignoreCleanupError() を使用してください。'
  );
  findMatches(
    findings,
    'source',
    normalized,
    lexed.code,
    /\.catch\s*\(\s*(?:\([^)]*\)|[A-Za-z0-9_$]+)?\s*=>\s*\{\s*;?\s*\}\s*\)/g,
    'no-empty-catch',
    '空の Promise .catch() ハンドラは禁止です。'
  );

  if (isSrc) {
    findMatches(findings, 'source', normalized, lexed.code, /\bconsole\./g, 'no-console-in-src', 'src/ 配下での console.* は禁止です。');
    findMatches(
      findings,
      'source',
      normalized,
      source,
      /\bconsole\s*\[\s*['"]/g,
      'no-console-in-src',
      'src/ 配下での console[] 呼び出しは禁止です。'
    );
    findMatches(findings, 'source', normalized, lexed.code, /\bdebugger\b/g, 'no-debugger-in-src', 'debugger の残置は禁止です。');
  }

  if (isTest) {
    findMatches(findings, 'source', normalized, lexed.code, /\.skip\s*\(/g, 'no-test-skip', 'テストの .skip() は禁止です。');
    findMatches(findings, 'source', normalized, lexed.code, /\.only\s*\(/g, 'no-test-only', 'テストの .only() は禁止です。');
    findMatches(findings, 'source', normalized, lexed.code, /(?:test|it)\.fixme\s*\(/g, 'no-test-fixme', '.fixme() は禁止です。');
    findMatches(findings, 'source', normalized, lexed.code, /(?:test|it)\.todo\s*\(/g, 'no-test-todo', '.todo() は禁止です。');
    findMatches(findings, 'source', normalized, lexed.code, /\b(?:xit|fit|xdescribe|fdescribe)\s*\(/g, 'no-test-skip', 'xit/fit/xdescribe/fdescribe は禁止です。');
  }

  findMatches(findings, 'source', normalized, lexed.comments, /@ts-ignore\b/g, 'no-ts-ignore', '@ts-ignore は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /@ts-expect-error\b/g, 'no-ts-expect-error', '@ts-expect-error は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /@ts-nocheck\b/g, 'no-ts-nocheck', '@ts-nocheck は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /eslint-disable\b/g, 'no-eslint-disable', 'eslint-disable は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /oxlint-disable\b/g, 'no-oxlint-disable', 'oxlint-disable は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /biome-ignore\b/g, 'no-biome-ignore', 'biome-ignore は禁止です。');
  findMatches(findings, 'source', normalized, lexed.comments, /\b(?:TODO|FIXME|HACK|XXX)\b/gi, 'no-todo-comment', '未完了コメントの残置は禁止です。');

  return findings;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return null;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      return null;
    }
    out.push(item);
  }
  return out;
}

function parseJsonRecord(rootDir: string, relPath: string, findings: AuditFinding[]): Record<string, unknown> | null {
  const absPath = path.join(rootDir, relPath);
  if (!fs.existsSync(absPath)) {
    findings.push({ category: 'config', file: relPath, line: 1, rule: 'missing-config', detail: '必須設定ファイルが見つかりません。' });
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    const record = asRecord(parsed);
    if (record === null) {
      findings.push({ category: 'config', file: relPath, line: 1, rule: 'invalid-config', detail: 'JSON ルートはオブジェクトである必要があります。' });
      return null;
    }
    return record;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : 'JSON パースに失敗しました。';
    findings.push({ category: 'config', file: relPath, line: 1, rule: 'invalid-json', detail });
    return null;
  }
}

export function auditConfigs(rootDir: string): AuditFinding[] {
  const findings: AuditFinding[] = [];

  const rootTs = parseJsonRecord(rootDir, 'tsconfig.json', findings);
  if (rootTs !== null) {
    const refsRaw = rootTs['references'];
    if (!Array.isArray(refsRaw)) {
      findings.push({ category: 'config', file: 'tsconfig.json', line: 1, rule: 'tsconfig-references', detail: 'references 配列が必要です。' });
    } else {
      const refPaths = new Set<string>();
      for (const item of refsRaw) {
        const rec = asRecord(item);
        if (typeof rec?.['path'] === 'string') {
          refPaths.add(rec['path']);
        }
      }
      if (!refPaths.has('./tsconfig.app.json') || !refPaths.has('./tsconfig.node.json')) {
        findings.push({ category: 'config', file: 'tsconfig.json', line: 1, rule: 'tsconfig-references', detail: 'tsconfig.app.json と tsconfig.node.json の参照が必要です。' });
      }
    }
  }

  const base = parseJsonRecord(rootDir, 'tsconfig.base.json', findings);
  if (base !== null) {
    const opts = asRecord(base['compilerOptions']);
    if (opts === null) {
      findings.push({ category: 'config', file: 'tsconfig.base.json', line: 1, rule: 'tsconfig-options', detail: 'compilerOptions がありません。' });
    } else {
      for (const flag of REQUIRED_TS_STRICT_FLAGS) {
        if (opts[flag] !== true) {
          findings.push({ category: 'config', file: 'tsconfig.base.json', line: 1, rule: `tsconfig-${flag}`, detail: `${flag} は true である必要があります。` });
        }
      }
      for (const flag of REQUIRED_TS_FALSE_FLAGS) {
        if (opts[flag] !== false) {
          findings.push({ category: 'config', file: 'tsconfig.base.json', line: 1, rule: `tsconfig-${flag}`, detail: `${flag} は false である必要があります。` });
        }
      }
      if (opts['esModuleInterop'] === false) {
        findings.push({ category: 'config', file: 'tsconfig.base.json', line: 1, rule: 'tsconfig-esModuleInterop', detail: 'esModuleInterop を false にできません。' });
      }
      for (const forbidden of FORBIDDEN_TS_OPTIONS) {
        if (forbidden in opts) {
          findings.push({ category: 'config', file: 'tsconfig.base.json', line: 1, rule: `tsconfig-forbidden-${forbidden}`, detail: `TypeScript 7 非互換/廃止オプション ${forbidden} は禁止です。` });
        }
      }
    }
  }

  const expectedIncludes: Record<string, readonly string[]> = {
    'tsconfig.app.json': ['src/**/*.ts'],
    'tsconfig.node.json': ['scripts/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts', 'vitest.config.ts', 'playwright.config.ts']
  };

  for (const cfgFile of ['tsconfig.app.json', 'tsconfig.node.json']) {
    const cfg = parseJsonRecord(rootDir, cfgFile, findings);
    if (cfg === null) {
      continue;
    }
    if (cfg['extends'] !== './tsconfig.base.json') {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-extends', detail: 'extends は "./tsconfig.base.json" である必要があります。' });
    }
    if ('exclude' in cfg) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-exclude', detail: 'exclude による型チェック除外は禁止です。' });
    }
    if ('files' in cfg) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-files', detail: 'files によるチェック対象縮小は禁止です。' });
    }
    const includes = asStringArray(cfg['include']);
    const requiredList = expectedIncludes[cfgFile] ?? [];
    if (includes === null || requiredList.some((entry) => !includes.includes(entry))) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-include', detail: '必須の include 対象が欠落しています。' });
    }
    const opts = asRecord(cfg['compilerOptions']);
    if (opts === null) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-options', detail: 'compilerOptions がありません。' });
      continue;
    }
    if (opts['noEmit'] !== true) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-noEmit', detail: 'noEmit は true である必要があります。' });
    }
    for (const flag of REQUIRED_TS_STRICT_FLAGS) {
      if (flag in opts && opts[flag] !== true) {
        findings.push({ category: 'config', file: cfgFile, line: 1, rule: `tsconfig-override-${flag}`, detail: `${flag} を緩和できません。` });
      }
    }
    for (const flag of REQUIRED_TS_FALSE_FLAGS) {
      if (flag in opts && opts[flag] !== false) {
        findings.push({ category: 'config', file: cfgFile, line: 1, rule: `tsconfig-override-${flag}`, detail: `${flag} を true に変更できません。` });
      }
    }
    if (opts['esModuleInterop'] === false) {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-esModuleInterop', detail: 'esModuleInterop を false にできません。' });
    }
    for (const forbidden of FORBIDDEN_TS_OPTIONS) {
      if (forbidden in opts) {
        findings.push({ category: 'config', file: cfgFile, line: 1, rule: `tsconfig-forbidden-${forbidden}`, detail: `${forbidden} は使用禁止です。` });
      }
    }
    const target = typeof opts['target'] === 'string' ? opts['target'].toLowerCase() : '';
    if (target === 'es3' || target === 'es5' || target === 'es6') {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-target', detail: `古い target (${target}) は禁止です。` });
    }
    const modRes = typeof opts['moduleResolution'] === 'string' ? opts['moduleResolution'].toLowerCase() : '';
    if (modRes === 'node' || modRes === 'node10' || modRes === 'classic') {
      findings.push({ category: 'config', file: cfgFile, line: 1, rule: 'tsconfig-moduleResolution', detail: `廃止された moduleResolution (${modRes}) は禁止です。` });
    }
  }

  const oxlint = parseJsonRecord(rootDir, '.oxlintrc.json', findings);
  if (oxlint !== null) {
    const options = asRecord(oxlint['options']);
    if (options?.['typeAware'] !== true) {
      findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-typeAware', detail: 'options.typeAware は true である必要があります。' });
    }
    if (options?.['reportUnusedDisableDirectives'] !== 'error') {
      findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-unused-disable', detail: 'reportUnusedDisableDirectives は "error" である必要があります。' });
    }
    const plugins = asStringArray(oxlint['plugins']);
    if (plugins === null || REQUIRED_OXLINT_PLUGINS.some((p) => !plugins.includes(p))) {
      findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-plugins', detail: '必須プラグイン (typescript, unicorn, oxc) が不足しています。' });
    }
    const categories = asRecord(oxlint['categories']);
    if (categories?.['correctness'] !== 'error' || categories?.['suspicious'] !== 'error') {
      findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-categories', detail: 'categories.correctness と suspicious は "error" である必要があります。' });
    }
    const rules = asRecord(oxlint['rules']);
    if (rules === null) {
      findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-rules', detail: 'rules がありません。' });
    } else {
      for (const ruleName of REQUIRED_OXLINT_ERROR_RULES) {
        if (rules[ruleName] !== 'error') {
          findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: `oxlint-rule-${ruleName}`, detail: `${ruleName} は "error" である必要があります。` });
        }
      }
    }
    const ignorePatterns = asStringArray(oxlint['ignorePatterns']);
    if (ignorePatterns !== null) {
      for (const pattern of ignorePatterns) {
        if (/(?:^|\/)(?:src|scripts|tests|e2e)(?:\/|$)|\*\*/.test(pattern) && !/^(?:dist|coverage|playwright-report|test-results)\/\*\*$/.test(pattern)) {
          findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-ignore-bypass', detail: `ignorePatterns でソースを除外できません: ${pattern}` });
        }
      }
    }
    const overridesRaw = oxlint['overrides'];
    if (Array.isArray(overridesRaw)) {
      for (const item of overridesRaw) {
        const rec = asRecord(item);
        const files = asStringArray(rec?.['files']);
        const overrideRules = asRecord(rec?.['rules']);
        if (files === null || overrideRules === null) {
          findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-override-invalid', detail: 'overrides の形式が不正です。' });
          continue;
        }
        for (const [ruleName, setting] of Object.entries(overrideRules)) {
          const isAllowedConsoleOverride =
            ruleName === 'eslint/no-console' && files.every((f) => ALLOWED_CONSOLE_OVERRIDE_FILES.has(f));
          if (!isAllowedConsoleOverride && REQUIRED_OXLINT_ERROR_RULES.some((r) => r === ruleName) && setting !== 'error') {
            findings.push({ category: 'config', file: '.oxlintrc.json', line: 1, rule: 'oxlint-override-bypass', detail: `overrides で必須ルール ${ruleName} を緩和できません。` });
          }
        }
      }
    }
  }

  const pkg = parseJsonRecord(rootDir, 'package.json', findings);
  if (pkg !== null) {
    const deps = asRecord(pkg['dependencies']);
    if (deps === null || Object.keys(deps).length > 0) {
      findings.push({ category: 'config', file: 'package.json', line: 1, rule: 'no-runtime-deps', detail: 'dependencies は空オブジェクト {} である必要があります。' });
    }
    for (const extraDepKey of ['optionalDependencies', 'peerDependencies']) {
      if (extraDepKey in pkg) {
        const extra = asRecord(pkg[extraDepKey]);
        if (extra === null || Object.keys(extra).length > 0) {
          findings.push({ category: 'config', file: 'package.json', line: 1, rule: `no-${extraDepKey}`, detail: `${extraDepKey} の追加は禁止です。` });
        }
      }
    }
    const devDeps = asRecord(pkg['devDependencies']);
    if (devDeps === null || Object.keys(devDeps).length === 0) {
      findings.push({ category: 'config', file: 'package.json', line: 1, rule: 'missing-dev-deps', detail: 'devDependencies が空です。' });
    } else {
      for (const [name, range] of Object.entries(devDeps)) {
        if (typeof range !== 'string' || !STRICT_LOWER_BOUND.test(range)) {
          findings.push({ category: 'config', file: 'package.json', line: 1, rule: 'lower-bound-version', detail: `${name} は >=x.y.z のみ（上限・OR 指定なし）である必要があります（現在: ${String(range)}）。` });
        }
      }
    }
    const engines = asRecord(pkg['engines']);
    const nodeEngine = engines?.['node'];
    if (typeof nodeEngine !== 'string' || !STRICT_LOWER_BOUND.test(nodeEngine)) {
      findings.push({ category: 'config', file: 'package.json', line: 1, rule: 'engines-node-lower-bound', detail: 'engines.node は >=x.y.z のみの下限指定である必要があります。' });
    }
    const scripts = asRecord(pkg['scripts']);
    if (scripts === null) {
      findings.push({ category: 'config', file: 'package.json', line: 1, rule: 'missing-scripts', detail: 'scripts フィールドがありません。' });
    } else {
      for (const req of REQUIRED_SCRIPTS_CHECKS) {
        const cmd = scripts[req.key];
        if (typeof cmd !== 'string' || !cmd.includes(req.mustContain)) {
          findings.push({ category: 'config', file: 'package.json', line: 1, rule: `script-${req.key}`, detail: `scripts.${req.key} は ${req.mustContain} を含む必要があります。` });
        }
      }
    }
  }

  for (const lockfile of FORBIDDEN_LOCKFILES) {
    if (fs.existsSync(path.join(rootDir, lockfile))) {
      findings.push({ category: 'config', file: lockfile, line: 1, rule: 'no-lockfile', detail: `バージョン固定を防ぐため ${lockfile} は禁止です。` });
    }
  }

  return findings;
}

export function auditDistHtml(indexHtml: string, namedHtml: string, expectedVersion: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (indexHtml !== namedHtml) {
    findings.push({ category: 'dist', file: 'dist/おっかけ再生さん.html', line: 1, rule: 'dist-mismatch', detail: 'dist/index.html と内容が一致していません。' });
  }
  if (!indexHtml.includes(`<meta http-equiv="Content-Security-Policy" content="${REQUIRED_CSP}">`)) {
    findings.push({ category: 'dist', file: 'dist/index.html', line: 1, rule: 'csp-mismatch', detail: '厳格 CSP メタタグが改変または欠損しています。' });
  }
  const externalUrlMatch = /(?:https?|wss?|ftp):\/\//i.exec(indexHtml);
  if (externalUrlMatch !== null) {
    findings.push({
      category: 'dist',
      file: 'dist/index.html',
      line: lineNumberAt(indexHtml, externalUrlMatch.index),
      rule: 'no-external-url',
      detail: '配布 HTML に外部 URL が含まれています。'
    });
  }
  const protocolRelMatch = /(?:src|href|action|data)\s*=\s*["']\/\//i.exec(indexHtml);
  if (protocolRelMatch !== null) {
    findings.push({
      category: 'dist',
      file: 'dist/index.html',
      line: lineNumberAt(indexHtml, protocolRelMatch.index),
      rule: 'no-external-url',
      detail: '配布 HTML にプロトコル相対の外部 URL が含まれています。'
    });
  }
  for (const id of REQUIRED_DOM_IDS) {
    if (!indexHtml.includes(`id="${id}"`)) {
      findings.push({ category: 'dist', file: 'dist/index.html', line: 1, rule: 'missing-dom-id', detail: `必須要素 id="${id}" が見つかりません。` });
    }
  }
  if (!indexHtml.includes(`おっかけ再生さん ${expectedVersion}`)) {
    findings.push({ category: 'dist', file: 'dist/index.html', line: 1, rule: 'version-mismatch', detail: `フッター表記が package.json のバージョン (${expectedVersion}) と一致しません。` });
  }
  return findings;
}

export function auditDist(rootDir: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const indexPath = path.join(rootDir, 'dist', 'index.html');
  const namedPath = path.join(rootDir, 'dist', 'おっかけ再生さん.html');
  if (!fs.existsSync(indexPath)) {
    findings.push({ category: 'dist', file: 'dist/index.html', line: 1, rule: 'missing-dist', detail: 'dist/index.html が存在しません。先に npm run build を実行してください。' });
    return findings;
  }
  if (!fs.existsSync(namedPath)) {
    findings.push({ category: 'dist', file: 'dist/おっかけ再生さん.html', line: 1, rule: 'missing-dist', detail: 'dist/おっかけ再生さん.html が存在しません。' });
    return findings;
  }
  const pkg = parseJsonRecord(rootDir, 'package.json', findings);
  const expectedVersion = typeof pkg?.['version'] === 'string' ? pkg['version'] : '';
  const indexHtml = fs.readFileSync(indexPath, 'utf8');
  const namedHtml = fs.readFileSync(namedPath, 'utf8');
  findings.push(...auditDistHtml(indexHtml, namedHtml, expectedVersion));
  return findings;
}

export function auditTestPresence(rootDir: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const relPath of REQUIRED_TEST_FILES) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      findings.push({ category: 'tests', file: relPath, line: 1, rule: 'missing-test-file', detail: '必須テストファイルが存在しません。' });
      continue;
    }
    const content = fs.readFileSync(absPath, 'utf8');
    const codeOnly = lexTypeScript(content).code;
    if (!codeOnly.includes('expect(')) {
      findings.push({ category: 'tests', file: relPath, line: 1, rule: 'empty-test-file', detail: 'アサーション (expect) がコード内に含まれていません。' });
    }
  }
  return findings;
}

const SECRET_RULES: readonly { rule: string; pattern: RegExp; detail: string }[] = [
  {
    rule: 'no-windows-user-path',
    pattern: new RegExp(['C:', '[\\\\/]', 'Users', '[\\\\/]'].join(''), 'gi'),
    detail: 'Windows ユーザー固有のローカルパスが含まれています。'
  },
  {
    rule: 'no-local-gits-path',
    pattern: new RegExp(['C:', '[\\\\/]', 'Local_Gits', '[\\\\/]'].join(''), 'gi'),
    detail: 'ローカル開発ディレクトリの絶対パスが含まれています。'
  },
  {
    rule: 'no-unix-home-path',
    pattern: new RegExp(['(?:^|[\\s"\'=])', '(?:\\/Users\\/|\\/home\\/)', '[A-Za-z0-9._-]+'].join(''), 'g'),
    detail: 'Unix 系ユーザー固有のホームパスが含まれています。'
  },
  {
    rule: 'no-private-key',
    pattern: new RegExp(['-----BEGIN', ' [A-Z ]*PRIVATE KEY-----'].join(''), 'g'),
    detail: '秘密鍵ヘッダが含まれています。'
  },
  {
    rule: 'no-aws-key',
    pattern: new RegExp(['\\bAK', 'IA[0-9A-Z]{16}\\b'].join(''), 'g'),
    detail: 'AWS アクセスキーの可能性があります。'
  },
  {
    rule: 'no-github-token',
    pattern: new RegExp(['\\b', 'gh', '[oupsrt]_[A-Za-z0-9_]{20,}'].join(''), 'g'),
    detail: 'GitHub トークンの可能性があります。'
  },
  {
    rule: 'no-github-pat',
    pattern: new RegExp(['github', '_pat_[A-Za-z0-9_]{20,}'].join(''), 'g'),
    detail: 'GitHub Fine-grained PAT の可能性があります。'
  },
  {
    rule: 'no-slack-token',
    pattern: new RegExp(['\\bxo', 'x[baprs]-[A-Za-z0-9-]{10,}'].join(''), 'g'),
    detail: 'Slack トークンの可能性があります。'
  },
  {
    rule: 'no-google-api-key',
    pattern: new RegExp(['AI', 'za[0-9A-Za-z\\-_]{30,}'].join(''), 'g'),
    detail: 'API キーの可能性があります。'
  },
  {
    rule: 'no-secret-key',
    pattern: new RegExp(['\\bs', 'k-[A-Za-z0-9_-]{20,}'].join(''), 'g'),
    detail: 'シークレットキーの可能性があります。'
  },
  {
    rule: 'no-personal-email',
    pattern: new RegExp(
      ['\\b[A-Za-z0-9._%+-]+@', '(?!users\\.noreply\\.', 'github\\.com\\b)', '[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b'].join(''),
      'gi'
    ),
    detail: 'GitHub 公式 noreply 以外のメールアドレスが含まれています。'
  }
];

export function auditSecretsText(file: string, content: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const rule of SECRET_RULES) {
    findMatches(findings, 'secrets', file.replaceAll('\\', '/'), content, rule.pattern, rule.rule, rule.detail);
  }
  return findings;
}

function collectFiles(dir: string, rootDir: string, extensions: ReadonlySet<string>, out: string[]): void {
  if (!fs.existsSync(dir)) {
    return;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'dist' ||
      entry.name === 'coverage' ||
      entry.name === 'playwright-report' ||
      entry.name === 'test-results'
    ) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, rootDir, extensions, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (
        extensions.has(ext) ||
        entry.name === '.gitignore' ||
        entry.name === '.gitattributes' ||
        entry.name === '.editorconfig' ||
        entry.name === 'LICENSE'
      ) {
        out.push(path.relative(rootDir, fullPath));
      }
    }
  }
}

export function runAllAudits(rootDir: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  findings.push(...auditConfigs(rootDir));

  const tsFiles: string[] = [];
  for (const targetDir of ['src', 'scripts', 'tests', 'e2e']) {
    collectFiles(path.join(rootDir, targetDir), rootDir, new Set(['.ts']), tsFiles);
  }
  for (const configTs of ['vitest.config.ts', 'playwright.config.ts']) {
    if (fs.existsSync(path.join(rootDir, configTs))) {
      tsFiles.push(configTs);
    }
  }
  for (const relPath of tsFiles) {
    const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    findings.push(...auditSourceText(relPath, content));
  }

  findings.push(...auditDist(rootDir));
  findings.push(...auditTestPresence(rootDir));

  const textFiles: string[] = [];
  collectFiles(
    rootDir,
    rootDir,
    new Set(['.ts', '.js', '.json', '.md', '.yml', '.yaml', '.html', '.css', '.txt', '.sh', '.ps1', '.svg']),
    textFiles
  );
  for (const relPath of textFiles) {
    const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    findings.push(...auditSecretsText(relPath, content));
  }

  return findings;
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const findings = runAllAudits(rootDir);
  if (findings.length > 0) {
    console.error(`Independent audit failed with ${findings.length} finding(s):`);
    for (const f of findings) {
      console.error(`[${f.category}] ${f.file}:${f.line} (${f.rule}) ${f.detail}`);
    }
    process.exit(1);
  }
  console.log('Independent audit passed: 0 findings across config, source, dist, tests, and secrets.');
}
