import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './src/client-v2/__tests__',
  testMatch: 'browser.e2e.test.ts',
  timeout: 45000,
  workers: 1,
  reporter: 'list',
  outputDir: './test-results',
  use: { headless: true, baseURL: 'http://127.0.0.1:18979', channel: process.env.PLAYWRIGHT_CHANNEL },
  webServer: {
    command: 'node scripts/browser-fixture.mjs',
    url: 'http://127.0.0.1:18979',
    reuseExistingServer: false,
    timeout: 30000,
  },
});
