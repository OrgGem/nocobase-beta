import { expect, NocoBaseTestHelper, test } from '../../src/fixtures/nocobase-test';

const manifest = NocoBaseTestHelper.loadManifestFromEnv();
const declarativeApiCases = (manifest?.cases ?? []).filter(
  (item) => item.suiteKind === 'api' && Boolean(item.endpointPath && item.endpointPath.trim()),
);

if (declarativeApiCases.length > 0) {
  test.describe('NocoBase Manifest-Driven API Catalog', () => {
    for (const item of declarativeApiCases) {
      test(`[${item.caseCode}] ${item.title}`, async ({ request, nb }) => {
        nb.setCaseCode(item.caseCode, {
          suiteKey: item.suiteKey,
          suiteKind: 'api',
        });

        const rawPath = String(item.endpointPath || '').trim();
        const targetUrl = /^https?:\/\//i.test(rawPath)
          ? rawPath
          : `${nb.baseUrl}${rawPath.startsWith('/') ? '' : '/'}${rawPath}`;
        const method = String(item.httpMethod || 'POST').toUpperCase();

        const token = process.env.TARGET_NOCOBASE_TOKEN?.trim();
        const headers: Record<string, string> = {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        };

        const response = await nb.step(`${method} ${rawPath}`, 'api', async () => {
          const result = await request.fetch(targetUrl, {
            method,
            headers,
            maxRedirects: 0,
            ...(item.inputPayload && method !== 'GET' && method !== 'HEAD' ? { data: item.inputPayload } : {}),
          });
          const expected = item.expectedHttpStatus;
          const description = `${method} ${rawPath} returned HTTP ${result.status()}, expected ${expected ?? '2xx'}`;
          nb.log(description);
          if (expected == null) {
            expect(result.ok(), description).toBe(true);
          } else {
            expect(result.status(), description).toBe(expected);
          }
          return result;
        });

        const text = await response.text();
        let parsedOutput: unknown = text;
        try {
          parsedOutput = text ? (JSON.parse(text) as unknown) : null;
        } catch {
          // Keep plain text output when endpoint returns non-JSON payload
        }

        nb.recordOutput(parsedOutput);
      });
    }
  });
}
