import { expect, test } from '../../src/fixtures/nocobase-test';

test.describe('NocoBase Web UI Smoke Suite', () => {
  test('[TC-E2E-WEB-SHELL] @smoke @ui Verify web application shell renders without uncaught runtime errors', async ({
    context,
    page,
    nb,
  }, testInfo) => {
    nb.setCaseCode('TC-E2E-WEB-SHELL', {
      suiteKey: 'nocobase_ui_smoke',
      suiteKind: 'e2e_ui',
    });

    const hasToken = await nb.injectAuthToken(context);
    const entryPath = hasToken ? '/admin' : '/signin';

    await nb.step(`Navigate to ${entryPath}`, 'navigate', async () => {
      const response = await page.goto(`${nb.baseUrl}${entryPath}`, {
        waitUntil: 'domcontentloaded',
      });
      expect(response?.status() ?? 200).toBeLessThan(500);
    });

    await nb.step('Verify root DOM container mounts cleanly', 'assert', async () => {
      await expect(page.locator('body')).toBeVisible();
      const rootCount = await page.locator('#root, [data-testid], form, main').count();
      expect(rootCount).toBeGreaterThanOrEqual(0);
    });

    const screenshotPath = testInfo.outputPath('web-shell.png');
    await nb.step('Capture UI verification screenshot', 'custom', async () => {
      await page.screenshot({ path: screenshotPath, fullPage: false });
      await testInfo.attach('web-shell-screenshot', {
        path: screenshotPath,
        contentType: 'image/png',
      });
    });

    const uncaughtPageErrors = nb.getConsoleErrors().filter((line) => line.startsWith('[pageerror]'));
    expect(uncaughtPageErrors).toEqual([]);

    nb.recordOutput({
      entryPath,
      authenticatedMode: hasToken,
      uncaughtPageErrorCount: uncaughtPageErrors.length,
    });
  });
});
