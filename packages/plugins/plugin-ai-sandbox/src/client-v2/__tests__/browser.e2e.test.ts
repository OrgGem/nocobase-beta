/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { test, expect } from '@playwright/test';
import type { SandboxRequest, SandboxResult } from '../../shared/protocol';

declare global {
  interface Window {
    run: (request: SandboxRequest, options?: { signal?: AbortSignal }) => Promise<SandboxResult>;
  }
}

test.beforeEach(async ({ page }) => {
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(message.text());
  });
  await page.goto('/');
  await page.waitForFunction(() => typeof window.run === 'function');
});

test('executes real MicroPython, JSON input, Unicode logs and downloadable files', async ({ page }) => {
  const result = await page.evaluate(() =>
    window.run({
      code: 'from nb import emit_file\nprint("Xin chào")\nresult = {"total": sum(input["values"])}\nemit_file("report.csv", "total\\n6")',
      input: { values: [1, 2, 3] },
    }),
  );
  expect(result.ok).toBe(true);
  expect(result.result).toEqual({ total: 6 });
  expect(result.stdout).toContain('Xin chào');
  expect(Buffer.from(result.files[0].base64, 'base64').toString()).toBe('total\n6');
  expect(await page.locator('iframe').count()).toBe(0);
});

test('isolates the app origin and blocks authenticated and external network requests', async ({ page, request }) => {
  const before = await (await request.get('/requests')).text();
  const result = await page.evaluate(() =>
    window.run({
      code: 'import js\nresult = {"dom": hasattr(js, "document"), "storage": hasattr(js, "localStorage")}\ntry:\n    await js.fetch(input["url"])\n    result["network"] = "allowed"\nexcept Exception:\n    result["network"] = "blocked"',
      input: { url: 'http://127.0.0.1:18979/secret' },
    }),
  );
  expect(result).toMatchObject({ ok: true, result: { dom: false, storage: false, network: 'blocked' } });
  expect(await (await request.get('/requests')).text()).toBe(before);
});

test('terminates infinite loops without blocking the page and supports explicit cancel', async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const timed = await window.run({ code: 'while True: pass', timeoutMs: 200 }).catch((error: Error) => error.message);
    const controller = new AbortController();
    const pending = window
      .run({ code: 'while True: pass' }, { signal: controller.signal })
      .catch((error: Error) => error.message);
    setTimeout(() => controller.abort(), 300);
    return { timed, cancelled: await pending };
  });
  expect(outcome).toEqual({ timed: 'Sandbox execution timed out', cancelled: 'Sandbox execution cancelled' });
  expect(await page.locator('iframe').count()).toBe(0);
});

test('discards variables and files between executions and rejects oversized output', async ({ page }) => {
  await page.evaluate(() => window.run({ code: 'secret = "previous"\nopen("/tmp/secret", "w").write(secret)' }));
  const result = await page.evaluate(() =>
    window.run({
      code: 'import os\nresult = {"variable": "secret" in globals(), "file": "secret" in os.listdir("/tmp")}',
    }),
  );
  expect(result).toMatchObject({ ok: true, result: { variable: false, file: false } });
  const large = await page.evaluate(() => window.run({ code: 'result = "x" * 65000' }));
  expect(large.ok).toBe(false);
});
