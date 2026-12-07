import { expect, test } from '../../src/fixtures/nocobase-test';

test.describe('NocoBase Core API Smoke Suite', () => {
  test('[TC-SMOKE-APP-INFO] @smoke Verify app:getInfo returns healthy version metadata', async ({ request, nb }) => {
    nb.setCaseCode('TC-SMOKE-APP-INFO', {
      suiteKey: 'nocobase_api_smoke',
      suiteKind: 'api',
    });

    const response = await nb.step('Request GET /api/app:getInfo', 'api', async () =>
      request.get(`${nb.baseUrl}/api/app:getInfo`),
    );

    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      data?: {
        version?: string;
        lang?: string;
        name?: string;
      };
    };

    expect(typeof body?.data?.version).toBe('string');
    expect((body?.data?.version || '').length).toBeGreaterThan(0);

    nb.recordOutput({
      httpStatus: response.status(),
      hasVersion: Boolean(body?.data?.version),
      lang: body?.data?.lang ?? null,
    });
  });

  test('[TC-SMOKE-LANG-ENDPOINT] @smoke Verify public localization bootstrap endpoint responds without 5xx', async ({
    request,
    nb,
  }) => {
    nb.setCaseCode('TC-SMOKE-LANG-ENDPOINT', {
      suiteKey: 'nocobase_api_smoke',
      suiteKind: 'api',
    });

    const response = await nb.step('Request GET /api/app:getLang', 'api', async () =>
      request.get(`${nb.baseUrl}/api/app:getLang`),
    );

    expect(response.status()).toBeLessThan(500);
    nb.recordOutput({
      ok: response.status() < 500,
      httpStatus: response.status(),
    });
  });
});
