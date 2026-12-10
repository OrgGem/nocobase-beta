const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { session } = require('./host-session.cjs');
async function main() {
  const { api, base, browserContext } = await session();
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, '../docs/host-fixture.json'), 'utf8'));
  const original = (await api('flowModels:findOne', { uid: fixture.tableUid })).data;
  const results = [];
  try {
    for (const mode of ['native', 'auto']) {
      const saved = structuredClone(original);
      saved.stepParams.tableSettings.pageSize = { pageSize: 100 };
      saved.stepParams.tableRenderOptimizerSettings = { render: { mode, maxHeight: 600 } };
      await api('flowModels:save', {}, saved);
      for (const prefix of ['/v/admin/', '/admin/']) {
        const { browser, context } = await browserContext();
        try {
          const page = await context.newPage();
          await page.goto(base + prefix + fixture.routeUid);
          await page.getByText('QA-0001-1', { exact: true }).waitFor({ timeout: 60000 });
          const virtual = await page.locator('.ant-table-tbody-virtual').count();
          const mountedRows = await page.locator('.ant-table-row[data-row-key]').count();
          assert.equal(virtual, mode === 'auto' ? 1 : 0);
          assert(mode === 'auto' ? mountedRows < 30 : mountedRows === 100);
          results.push({ mode, prefix, virtual: !!virtual, mountedRows, persistedAfterReload: true });
          console.log('PASS', mode, prefix, mountedRows);
          if (mode === 'auto') {
            console.log(
              'editor controls',
              await page.getByRole('button').evaluateAll((buttons) =>
                buttons.slice(0, 6).map((button) => ({
                  title: button.getAttribute('title'),
                  label: button.getAttribute('aria-label'),
                  text: button.textContent,
                })),
              ),
            );
          }
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    await api('flowModels:save', {}, original);
  }
  await fs.writeFile(
    path.join(__dirname, '../docs/host-modes.json'),
    JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2),
  );
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
