// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { normalizeExternalIngestPayload, ReportParseError } from '../services/ReportParserService';

function reportWith(attachments: unknown[]) {
  return {
    suites: [
      {
        file: 'catalog/manifest-driven.spec.ts',
        specs: [
          {
            title: '[orders.list] List orders',
            tests: [
              {
                projectName: 'chromium',
                status: 'flaky',
                results: [
                  { status: 'failed', duration: 10 },
                  { status: 'passed', duration: 20, attachments, stdout: [{ text: 'Attempt 2\n' }] },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

function encodeEvidence(data: object) {
  return Buffer.from(JSON.stringify(data)).toString('base64');
}

describe('Playwright JSON catalog identity and evidence', () => {
  it('keeps the last attempt evidence and status even when the title refers to a different case', () => {
    const steps = [{ index: 1, name: 'GET /api/orders', action: 'api', passed: true, durationMs: 16 }];
    const body = encodeEvidence({
      caseCode: 'orders.catalog',
      caseTitle: 'Catalog',
      suiteKey: 'orders',
      suiteKind: 'api',
      actualOutput: { total: 2 },
      steps,
      logs: ['HTTP 200'],
      consoleErrors: ['console message'],
      networkErrors: ['network event'],
    });
    const report = reportWith([
      { contentType: 'application/vnd.nocobase.evidence+json', body },
      { contentType: 'image/png', path: 'result.png' },
      { name: 'trace', path: 'trace.zip' },
    ]);
    const result = normalizeExternalIngestPayload({ format: 'playwright_json', report: JSON.stringify(report) });
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0]).toMatchObject({
      caseCode: 'orders.catalog',
      caseTitle: 'Catalog',
      suiteKey: 'orders',
      suiteKind: 'api',
      actualOutput: { total: 2 },
      durationMs: 30,
      status: 'flaky',
      artifacts: {
        steps,
        logs: ['Attempt 2', 'HTTP 200'],
        screenshots: ['result.png'],
        traceUrl: 'trace.zip',
        consoleErrors: ['console message'],
        networkErrors: ['network event'],
      },
    });
  });

  it('recognizes bracketed codes without a helper and preserves falsy output when auto-detecting Playwright', () => {
    const report = reportWith([{ name: 'nocobase-evidence', body: encodeEvidence({ actualOutput: false }) }]);
    expect(normalizeExternalIngestPayload({ report }).cases[0]).toMatchObject({
      caseCode: 'orders.list',
      actualOutput: false,
    });
    expect(normalizeExternalIngestPayload({ report: reportWith([]) }).cases[0].caseCode).toBe('orders.list');
  });

  it('rejects malformed, file-only, and invalid step evidence instead of silently dropping it', () => {
    for (const data of [{ body: 'invalid' }, { path: 'missing.json' }, { body: encodeEvidence({ steps: [{}] }) }]) {
      const report = reportWith([{ name: 'nocobase-evidence', ...data }]);
      expect(() => normalizeExternalIngestPayload({ format: 'playwright_json', report })).toThrow(ReportParseError);
    }
  });
});
