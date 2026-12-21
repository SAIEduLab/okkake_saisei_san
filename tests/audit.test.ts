import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REQUIRED_CSP,
  REQUIRED_DOM_IDS,
  auditConfigs,
  auditDistHtml,
  auditSecretsText,
  auditSourceText
} from '../scripts/audit.ts';

function makeValidHtml(version = '0.2.0'): string {
  const ids = REQUIRED_DOM_IDS.map((id) => `<div id="${id}"></div>`).join('\n');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${REQUIRED_CSP}"></head><body>${ids}<span>おっかけ再生さん ${version}</span></body></html>`;
}

describe('auditSourceText', () => {
  it('passes clean TypeScript code', () => {
    const clean = [
      'export function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
      'const label = "any @ts-ignore oxlint-disable TODO";',
      'const check = a !== b && !flag;'
    ].join('\n');
    expect(auditSourceText('src/sample.ts', clean)).toEqual([]);
  });

  it('detects any, double assertion variants, and non-null assertion bypasses', () => {
    const sample = [
      'const x: any = 1;',
      'const y = x as unknown as string;',
      'const y2 = (x as unknown) as string;',
      'const z = maybeValue!;',
      'const z2 = maybeValue !;',
      'const z3 = "text"!;',
      'const z4 = obj.return!;'
    ].join('\n');
    const findings = auditSourceText('src/sample.ts', sample);
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain('no-any');
    expect(rules.filter((r) => r === 'no-double-assertion')).toHaveLength(2);
    expect(rules.filter((r) => r === 'no-non-null-assertion')).toHaveLength(4);
  });

  it('does not mask multiline code after postfix increment division or property keyword division', () => {
    const sample = [
      'const a = count++ / 2;',
      'const b: any = obj.return / 3;',
      'const c = eval("1");'
    ].join('\n');
    const rules = auditSourceText('src/sample.ts', sample).map((f) => f.rule);
    expect(rules).toContain('no-any');
    expect(rules).toContain('no-eval');
  });

  it('detects empty catch and empty promise catch across non-src files too', () => {
    const sample = [
      'try { run(); } catch { ; }',
      'Promise.resolve().catch(() => {});'
    ].join('\n');
    const rules = auditSourceText('scripts/sample.ts', sample).map((f) => f.rule);
    expect(rules.filter((r) => r === 'no-empty-catch')).toHaveLength(2);
  });

  it('detects suppress comments and unfinished comments', () => {
    const sample = [
      '// @ts-ignore',
      '// @ts-expect-error',
      '// @ts-nocheck',
      '// eslint-disable',
      '// oxlint-disable',
      '// TODO: fix later'
    ].join('\n');
    const rules = auditSourceText('src/sample.ts', sample).map((f) => f.rule);
    expect(rules).toContain('no-ts-ignore');
    expect(rules).toContain('no-ts-expect-error');
    expect(rules).toContain('no-ts-nocheck');
    expect(rules).toContain('no-eslint-disable');
    expect(rules).toContain('no-oxlint-disable');
    expect(rules).toContain('no-todo-comment');
  });

  it('detects empty catch, console, and debugger in src/', () => {
    const sample = [
      'try { doWork(); } catch {}',
      'console.log(1);',
      'debugger;'
    ].join('\n');
    const rules = auditSourceText('src/sample.ts', sample).map((f) => f.rule);
    expect(rules).toContain('no-empty-catch');
    expect(rules).toContain('no-console-in-src');
    expect(rules).toContain('no-debugger-in-src');
  });

  it('detects skipped or focused tests in tests/ and e2e/', () => {
    const sample = [
      'it.skip("a", () => {});',
      'it.only("b", () => {});',
      'test.fixme("c", () => {});',
      'it.todo("d");',
      'xit("e", () => {});',
      'fit("f", () => {});'
    ].join('\n');
    const rules = auditSourceText('tests/sample.test.ts', sample).map((f) => f.rule);
    expect(rules).toContain('no-test-skip');
    expect(rules).toContain('no-test-only');
    expect(rules).toContain('no-test-fixme');
    expect(rules).toContain('no-test-todo');
  });

  it('does not flag unary negation after return or division syntax', () => {
    const sample = 'export function invert(flag: boolean, a: number, b: number): boolean { return!flag && a / b > 0; }';
    expect(auditSourceText('src/sample.ts', sample)).toEqual([]);
  });
});

describe('auditConfigs', () => {
  it('passes the current repository configs', () => {
    const rootDir = path.resolve(import.meta.dirname, '..');
    expect(auditConfigs(rootDir)).toEqual([]);
  });

  it('flags relaxed tsconfig, relaxed oxlint, pinned versions, and lockfile', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okkake-audit-'));
    try {
      fs.writeFileSync(
        path.join(tmp, 'tsconfig.json'),
        JSON.stringify({ references: [] })
      );
      fs.writeFileSync(
        path.join(tmp, 'tsconfig.base.json'),
        JSON.stringify({ compilerOptions: { strict: false, alwaysStrict: true, skipLibCheck: true } })
      );
      fs.writeFileSync(
        path.join(tmp, 'tsconfig.app.json'),
        JSON.stringify({ extends: './tsconfig.base.json', exclude: ['src/app.ts'], compilerOptions: { noEmit: false, target: 'es5', allowUnreachableCode: true } })
      );
      fs.writeFileSync(
        path.join(tmp, 'tsconfig.node.json'),
        JSON.stringify({ extends: './tsconfig.base.json', compilerOptions: { noEmit: true, moduleResolution: 'node10' } })
      );
      fs.writeFileSync(
        path.join(tmp, '.oxlintrc.json'),
        JSON.stringify({
          options: { typeAware: false },
          plugins: ['oxc'],
          categories: { correctness: 'warn' },
          ignorePatterns: ['src/**'],
          overrides: [{ files: ['src/**/*.ts'], rules: { 'typescript/no-explicit-any': 'off' } }],
          rules: { 'typescript/no-explicit-any': 'warn' }
        })
      );
      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({
          dependencies: { leftpad: '1.0.0' },
          devDependencies: { typescript: '>=7.1.2 <8.0.0' },
          engines: { node: '26.15.1' },
          scripts: { typecheck: 'true' }
        })
      );
      fs.writeFileSync(path.join(tmp, 'package-lock.json'), '{}');
      fs.writeFileSync(path.join(tmp, 'yarn.lock'), '');

      const rules = auditConfigs(tmp).map((f) => f.rule);
      expect(rules).toContain('tsconfig-references');
      expect(rules).toContain('tsconfig-strict');
      expect(rules).toContain('tsconfig-skipLibCheck');
      expect(rules).toContain('tsconfig-forbidden-alwaysStrict');
      expect(rules).toContain('tsconfig-exclude');
      expect(rules).toContain('tsconfig-override-allowUnreachableCode');
      expect(rules).toContain('tsconfig-noEmit');
      expect(rules).toContain('tsconfig-target');
      expect(rules).toContain('tsconfig-moduleResolution');
      expect(rules).toContain('oxlint-typeAware');
      expect(rules).toContain('oxlint-plugins');
      expect(rules).toContain('oxlint-categories');
      expect(rules).toContain('oxlint-ignore-bypass');
      expect(rules).toContain('oxlint-override-bypass');
      expect(rules).toContain('oxlint-rule-typescript/no-explicit-any');
      expect(rules).toContain('no-runtime-deps');
      expect(rules).toContain('lower-bound-version');
      expect(rules).toContain('engines-node-lower-bound');
      expect(rules).toContain('script-typecheck');
      expect(rules).toContain('no-lockfile');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('auditDistHtml', () => {
  it('passes valid identical offline HTML', () => {
    const html = makeValidHtml('0.2.0');
    expect(auditDistHtml(html, html, '0.2.0')).toEqual([]);
  });

  it('detects CSP change, external URL, protocol-relative URL, mismatch, missing ID, and version mismatch', () => {
    const bad = '<html><script src="https://example.com/x.js"></script><img src="//cdn.example/a.png"></html>';
    const rules = auditDistHtml(bad, bad + 'x', '0.2.0').map((f) => f.rule);
    expect(rules).toContain('dist-mismatch');
    expect(rules).toContain('csp-mismatch');
    expect(rules.filter((r) => r === 'no-external-url')).toHaveLength(2);
    expect(rules).toContain('missing-dom-id');
    expect(rules).toContain('version-mismatch');
  });
});

describe('auditSecretsText', () => {
  it('detects Windows user paths (slash & backslash) and token patterns', () => {
    const sample = [
      ['path=C:', 'Users', 'someone'].join('\\'),
      ['path2=C:', 'Users', 'someone'].join('/'),
      ['tok=gh', 'p_', 'a'.repeat(24)].join(''),
      ['key=s', 'k-proj_', 'a'.repeat(24)].join('')
    ].join('\n');
    const rules = auditSecretsText('README.md', sample).map((f) => f.rule);
    expect(rules.filter((r) => r === 'no-windows-user-path')).toHaveLength(2);
    expect(rules).toContain('no-github-token');
    expect(rules).toContain('no-secret-key');
  });

  it('detects non-noreply email addresses while allowing GitHub noreply', () => {
    const sample = [
      ['mail=alice', '@', 'example.org'].join(''),
      ['ok=12345+demo', '@', 'users.noreply.github.com'].join('')
    ].join('\n');
    const rules = auditSecretsText('README.md', sample).map((f) => f.rule);
    expect(rules).toEqual(['no-personal-email']);
  });
});
