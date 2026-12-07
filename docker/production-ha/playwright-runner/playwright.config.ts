import { defineConfig, devices, type ReporterDescription } from '@playwright/test';

const baseURL = (process.env.TARGET_BASE_URL || 'http://localhost:13000').trim().replace(/\/+$/, '');
const jsonOutputFile = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME?.trim();

const reporters: ReporterDescription[] = [['list']];
if (jsonOutputFile) {
  reporters.push(['json', { outputFile: jsonOutputFile }]);
}

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: Number.parseInt(process.env.PLAYWRIGHT_RETRIES || '0', 10) || 0,
  workers: Number.parseInt(process.env.PLAYWRIGHT_WORKERS || '2', 10) || 2,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: reporters,
  use: {
    baseURL,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
});
