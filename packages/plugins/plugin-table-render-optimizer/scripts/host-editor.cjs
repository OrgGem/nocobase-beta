const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { session } = require('./host-session.cjs');
async function main() {
  const { api, base, browserContext } = await session();
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, '../docs/host-fixture.json'), 'utf8'));
  const original = (await api('flowModels:findOne', { uid: fixture.tableUid })).data;
  const small = structuredClone(original);
  small.stepParams.tableSettings.pageSize = { pageSize: 20 };
  await api('flowModels:save', {}, small);
  const results = [];
  try {
    for (const prefix of ['/v/admin/', '/admin/']) {
      const { browser, context } = await browserContext();
      try {
        const page = await context.newPage();
        await page.goto(base + prefix + fixture.routeUid);
        await page.getByText('QA-0001-1', { exact: true }).waitFor({ timeout: 60000 });
        let editor = page.getByTitle('UI Editor', { exact: true });
        if (!(await editor.count())) {
          editor = page.getByRole('button').first();
          await editor.hover();
          await page.getByRole('tooltip').waitFor();
          assert.match(await page.getByRole('tooltip').innerText(), /UI Editor/i);
        }
        const editorButton = await editor.elementHandle();
        await editorButton.click();
        await page.waitForFunction(
          () =>
            !document.querySelector('.ant-table-tbody-virtual') &&
            document.querySelectorAll('.ant-table-row[data-row-key]').length === 20,
        );
        await editorButton.click();
        await page.locator('.ant-table-tbody-virtual').waitFor();
        results.push({ prefix, nativeWhileEditing: true, optimizedAfterEditing: true });
        console.log('PASS UI Editor', prefix);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await api('flowModels:save', {}, original);
  }
  await fs.writeFile(
    path.join(__dirname, '../docs/host-editor.json'),
    JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2),
  );
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
