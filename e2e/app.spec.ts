import { expect, test, type Page } from '@playwright/test';

interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  cspViolations: string[];
  externalRequests: string[];
}

function attachDiagnostics(page: Page): Diagnostics {
  const diag: Diagnostics = {
    consoleErrors: [],
    pageErrors: [],
    cspViolations: [],
    externalRequests: []
  };
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      diag.consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    diag.pageErrors.push(err.message);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('http://127.0.0.1:4173') && !url.startsWith('data:') && !url.startsWith('blob:')) {
      diag.externalRequests.push(url);
    }
  });
  return diag;
}

async function installCspMonitor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.defineProperty(window, '__cspViolations', { value: violations, enumerable: false });
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.violatedDirective}:${event.blockedURI}`);
    });
  });
}

async function assertCleanDiagnostics(page: Page, diag: Diagnostics): Promise<void> {
  const cspList = await page.evaluate(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window, '__cspViolations');
    return Array.isArray(descriptor?.value) ? descriptor.value.map(String) : [];
  });
  expect(diag.consoleErrors).toEqual([]);
  expect(diag.pageErrors).toEqual([]);
  expect(diag.externalRequests).toEqual([]);
  expect(cspList).toEqual([]);
}

test('live preview, frosted freeze transition, delayed playback, pause/delay change, and stop flow', async ({ page }) => {
  await installCspMonitor(page);
  const diag = attachDiagnostics(page);

  await page.goto('/index.html');
  await expect(page.locator('#status')).toHaveText('● いまのカメラ（まだためていないよ）', { timeout: 10000 });
  await expect(page.locator('#overlay')).toBeHidden();
  await expect(page.locator('#screen')).not.toHaveClass(/frosted/);

  const previewHasPixels = await page.evaluate(() => {
    const canvas = document.getElementById('playback');
    if (!(canvas instanceof HTMLCanvasElement)) {
      return false;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return false;
    }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const r0 = data[0] ?? 0;
    const g0 = data[1] ?? 0;
    const b0 = data[2] ?? 0;
    for (let i = 4; i < data.length; i += 64) {
      if ((data[i] ?? 0) !== r0 || (data[i + 1] ?? 0) !== g0 || (data[i + 2] ?? 0) !== b0) {
        return true;
      }
    }
    return false;
  });
  expect(previewHasPixels).toBe(true);

  await page.locator('button[data-delta="1"]').click();
  await expect(page.locator('#delayBadge')).toHaveText('11秒 あと');
  await page.locator('button[data-delta="-1"]').click();
  await expect(page.locator('#delayBadge')).toHaveText('10秒 あと');

  await page.fill('#minutes', '0');
  await page.fill('#seconds', '2');
  await page.locator('#seconds').blur();
  await expect(page.locator('#delayBadge')).toHaveText('2秒 あと');

  await page.click('#start');
  await expect(page.locator('#screen')).toHaveClass(/frosted/, { timeout: 5000 });
  await expect(page.locator('#overlay')).toBeVisible();
  await expect(page.locator('#start')).toHaveText('■ おわる');

  await expect(page.locator('#status')).toHaveText('● あとから見ているよ', { timeout: 10000 });
  await expect(page.locator('#screen')).not.toHaveClass(/frosted/);
  await expect(page.locator('#overlay')).toBeHidden();

  await page.click('#pause');
  await expect(page.locator('#status')).toHaveText('Ⅱ おやすみ中');
  await page.fill('#seconds', '1');
  await page.locator('#seconds').blur();
  await expect(page.locator('#delayBadge')).toHaveText('1秒 あと');
  await page.click('#pause');
  await expect(page.locator('#status')).toHaveText('● あとから見ているよ', { timeout: 10000 });

  await page.click('#start');
  await expect(page.locator('#status')).toHaveText('● いまのカメラ（まだためていないよ）', { timeout: 5000 });
  await expect(page.locator('#screen')).not.toHaveClass(/frosted/);

  await assertCleanDiagnostics(page, diag);
});

test('audio enabled recording and delayed playback works without errors', async ({ page }) => {
  await installCspMonitor(page);
  const diag = attachDiagnostics(page);

  await page.goto('/index.html');
  await expect(page.locator('#status')).toHaveText('● いまのカメラ（まだためていないよ）', { timeout: 10000 });

  await page.check('#audio');
  await page.fill('#seconds', '1');
  await page.locator('#seconds').blur();
  await page.click('#start');

  await expect(page.locator('#status')).toHaveText('● あとから見ているよ', { timeout: 12000 });
  const techText = await page.locator('#tech').textContent();
  expect(techText ?? '').toMatch(/音 \d+\.\d+MB/);
  expect(techText ?? '').not.toContain('音 0.0MB');
  await page.click('#start');
  await expect(page.locator('#status')).toHaveText('● いまのカメラ（まだためていないよ）', { timeout: 5000 });

  await assertCleanDiagnostics(page, diag);
});

test('responsive viewports have no horizontal overflow and serve Japanese HTML', async ({ page }) => {
  await installCspMonitor(page);
  const diag = attachDiagnostics(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/%E3%81%8A%E3%81%A3%E3%81%8B%E3%81%91%E5%86%8D%E7%94%9F%E3%81%95%E3%82%93.html');
  await expect(page.locator('h1')).toHaveText('おっかけ再生さん');
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflowDesktop).toBe(false);

  await page.setViewportSize({ width: 480, height: 800 });
  const overflowMobile = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflowMobile).toBe(false);

  await assertCleanDiagnostics(page, diag);
});
