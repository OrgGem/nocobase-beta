/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import fs from 'node:fs';
import {
  test as base,
  chromium,
  expect,
  type BrowserContext,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { NOCOBASE_EVIDENCE_CONTENT_TYPE } from '../report-mapper';
import type {
  E2EStepExecutionTrace,
  NocoBaseEvidencePayload,
  TestRunManifest,
  TestSuiteKind,
} from '../types';

export type StepActionKind = 'navigate' | 'click' | 'fill' | 'assert' | 'api' | 'custom';

export class NocoBaseTestHelper {
  public readonly baseUrl: string;
  public readonly pgSchema: string;
  public readonly tenantKey: string;
  public readonly manifest: TestRunManifest | null;

  private caseCode?: string;
  private suiteKey?: string;
  private suiteKind?: TestSuiteKind;
  private actualOutput: unknown = undefined;
  private hasRecordedOutput = false;
  private readonly steps: E2EStepExecutionTrace[] = [];
  private readonly consoleErrors: string[] = [];
  private readonly networkErrors: string[] = [];
  private readonly logs: string[] = [];
  private readonly attachedPages = new WeakSet<Page>();

  constructor(private readonly testInfo: TestInfo) {
    this.baseUrl = (process.env.TARGET_BASE_URL || 'http://localhost:13000').trim().replace(/\/+$/, '');
    this.pgSchema = (process.env.PG_SCHEMA || 'public').trim();
    this.tenantKey = (process.env.TEST_TENANT_KEY || 'default').trim();
    this.manifest = NocoBaseTestHelper.loadManifestFromEnv();
  }

  static loadManifestFromEnv(): TestRunManifest | null {
    const manifestPath = process.env.NB_MANIFEST_FILE?.trim();
    if (!manifestPath || !fs.existsSync(manifestPath)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as TestRunManifest;
    } catch {
      return null;
    }
  }

  setCaseCode(caseCode: string, meta?: { suiteKey?: string; suiteKind?: TestSuiteKind }): void {
    this.caseCode = caseCode.trim();
    if (meta?.suiteKey) this.suiteKey = meta.suiteKey.trim();
    if (meta?.suiteKind) this.suiteKind = meta.suiteKind;
  }

  recordOutput(output: unknown): void {
    this.actualOutput = output;
    this.hasRecordedOutput = true;
  }

  log(message: string): void {
    this.logs.push(`${new Date().toISOString()} ${message}`);
  }

  getConsoleErrors(): readonly string[] {
    return this.consoleErrors;
  }

  getNetworkErrors(): readonly string[] {
    return this.networkErrors;
  }

  observePage(page: Page): Page {
    if (this.attachedPages.has(page)) {
      return page;
    }
    this.attachedPages.add(page);

    page.on('pageerror', (err) => {
      this.consoleErrors.push(`[pageerror] ${err.message}`);
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        this.consoleErrors.push(`[console.error] ${msg.text()}`);
      }
    });

    page.on('response', (resp) => {
      const status = resp.status();
      const url = resp.url();
      if (status >= 500 || (status >= 400 && url.includes('/api/'))) {
        this.networkErrors.push(`HTTP ${status} ${resp.request().method()} ${url}`);
      }
    });

    return page;
  }

  async injectAuthToken(context: BrowserContext, explicitToken?: string): Promise<boolean> {
    const token = (explicitToken ?? process.env.TARGET_NOCOBASE_TOKEN ?? '').trim();
    if (!token) {
      return false;
    }
    await context.addInitScript((injectedToken: string) => {
      window.localStorage.setItem('NOCOBASE_TOKEN', injectedToken);
    }, token);
    return true;
  }

  async step<T>(name: string, action: StepActionKind, fn: () => Promise<T>): Promise<T> {
    const stepIndex = this.steps.length + 1;
    const startedAt = Date.now();
    return base.step(name, async () => {
      try {
        const result = await fn();
        this.steps.push({
          index: stepIndex,
          name,
          action,
          passed: true,
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        return result;
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        this.steps.push({
          index: stepIndex,
          name,
          action,
          passed: false,
          durationMs: Math.max(0, Date.now() - startedAt),
          errorMessage: errMsg.slice(0, 500),
        });
        throw error;
      }
    });
  }

  async flushEvidenceAttachment(): Promise<void> {
    const payload: NocoBaseEvidencePayload = {
      ...(this.caseCode ? { caseCode: this.caseCode } : {}),
      ...(this.suiteKey ? { suiteKey: this.suiteKey } : {}),
      ...(this.suiteKind ? { suiteKind: this.suiteKind } : {}),
      ...(this.hasRecordedOutput ? { actualOutput: this.actualOutput } : {}),
      ...(this.steps.length > 0 ? { steps: this.steps } : {}),
      ...(this.consoleErrors.length > 0 ? { consoleErrors: this.consoleErrors.slice(0, 50) } : {}),
      ...(this.networkErrors.length > 0 ? { networkErrors: this.networkErrors.slice(0, 50) } : {}),
      ...(this.logs.length > 0 ? { logs: this.logs.slice(-100) } : {}),
    };

    if (Object.keys(payload).length === 0) {
      return;
    }

    await this.testInfo.attach('nocobase-evidence', {
      contentType: NOCOBASE_EVIDENCE_CONTENT_TYPE,
      body: Buffer.from(JSON.stringify(payload), 'utf8'),
    });
  }
}

type NocoBaseFixtures = {
  nb: NocoBaseTestHelper;
};

export const test = base.extend<NocoBaseFixtures>({
  context: async ({ browser }, use) => {
    const cdpUrl = process.env.BROWSER_CDP_URL?.trim();
    if (cdpUrl) {
      const remoteBrowser = await chromium.connectOverCDP(cdpUrl);
      const remoteContext = await remoteBrowser.newContext({
        baseURL: (process.env.TARGET_BASE_URL || 'http://localhost:13000').trim().replace(/\/+$/, ''),
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      try {
        await use(remoteContext);
      } finally {
        await remoteContext.close().catch(() => undefined);
        await remoteBrowser.close().catch(() => undefined);
      }
      return;
    }

    const localContext = await browser.newContext({
      baseURL: (process.env.TARGET_BASE_URL || 'http://localhost:13000').trim().replace(/\/+$/, ''),
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 900 },
    });
    try {
      await use(localContext);
    } finally {
      await localContext.close().catch(() => undefined);
    }
  },

  nb: async ({}, use, testInfo) => {
    const helper = new NocoBaseTestHelper(testInfo);
    try {
      await use(helper);
    } finally {
      await helper.flushEvidenceAttachment();
    }
  },

  page: async ({ context, nb }, use) => {
    const page = await context.newPage();
    nb.observePage(page);
    await use(page);
  },
});

export { expect };
