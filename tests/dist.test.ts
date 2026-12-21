import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { REQUIRED_CSP, REQUIRED_DOM_IDS, auditDist } from '../scripts/audit.ts';

const rootDir = path.resolve(import.meta.dirname, '..');

describe('dist deliverable', () => {
  it('passes auditDist with identical index.html and おっかけ再生さん.html', () => {
    expect(auditDist(rootDir)).toEqual([]);
  });

  it('contains valid inline JavaScript, strict CSP, frost layer, and all required IDs', () => {
    const indexPath = path.join(rootDir, 'dist', 'index.html');
    const namedPath = path.join(rootDir, 'dist', 'おっかけ再生さん.html');
    const html = fs.readFileSync(indexPath, 'utf8');
    const namedHtml = fs.readFileSync(namedPath, 'utf8');
    expect(namedHtml).toBe(html);
    expect(html).toContain(`content="${REQUIRED_CSP}"`);
    expect(html).toContain('class="frost"');
    expect(html).toContain('id="delayBadge">10秒 あと</span>');
    expect(html).toContain('prefers-reduced-motion:reduce');
    for (const id of REQUIRED_DOM_IDS) {
      expect(html).toContain(`id="${id}"`);
    }
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const inlineJs = scriptMatch?.[1] ?? '';
    expect(inlineJs.length).toBeGreaterThan(1000);
    expect(() => new vm.Script(inlineJs, { filename: 'dist/index.html' })).not.toThrow();
    expect(/https?:\/\//i.test(html)).toBe(false);
  });
});
