const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { session } = require('./host-session.cjs');
async function main() {
  const { api, base, browserContext } = await session();
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, '../docs/host-fixture.json'), 'utf8'));
  const model = (await api('flowModels:findOne', { uid: fixture.tableUid })).data;
  model.stepParams.tableSettings.pageSize = { pageSize: 100 };
  await api('flowModels:save', {}, model);
  const results = [];
  for (const node of ['app1', 'app2']) {
    const plugins = {};
    for (const runtime of ['listEnabled', 'listEnabledV2']) {
      const list = await api(`pm:${runtime}`, {}, undefined, node);
      plugins[runtime] = list.data.find((plugin) => plugin.packageName === 'plugin-table-render-optimizer');
      assert(plugins[runtime], `${node} ${runtime}: plugin absent`);
    }
    for (const prefix of ['/v/admin/', '/admin/']) {
      const { browser, context } = await browserContext(node);
      try {
        const page = await context.newPage();
        const errors = [];
        const bundles = [];
        page.on('pageerror', (error) => {
          errors.push(error.message);
          console.error('PAGEERROR', error.message);
        });
        page.on('response', (response) => {
          if (response.url().includes('/plugin-table-render-optimizer/'))
            bundles.push({ url: new URL(response.url()).pathname, status: response.status() });
          if (response.status() >= 400 && !response.url().includes('favicon_no_exist.ico'))
            errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
        });
        await page.goto(base + prefix + fixture.routeUid);
        console.log('Opened', node, prefix);
        const row = page.locator('.ant-table-row[data-row-key]').first();
        await row.getByText('QA-0001-1', { exact: true }).waitFor({ timeout: 60000 });
        assert.equal(await page.locator('.ant-table-tbody-virtual').count(), 1);
        assert((await page.locator('.ant-table-row[data-row-key]').count()) < 30);
        await row.locator('input[type=checkbox]').check();
        assert(await row.locator('input[type=checkbox]').isChecked());
        await row.locator('input[type=checkbox]').uncheck();
        console.log('buttons', (await page.getByRole('button').allTextContents()).slice(0, 16));
        await page.screenshot({ path: path.join(__dirname, '../docs/host-table.png') });
        if (process.argv.includes('--probe')) {
          page.on('console', (message) => {
            if (message.type() === 'error') console.log('console', message.text().slice(0, 1000));
          });
          page.on('request', (request) => {
            if (request.url().includes(fixture.collection)) console.log('request', new URL(request.url()).pathname);
          });
          await page.getByRole('button', { name: /Refresh/ }).click();
          await page.waitForTimeout(1000);
          console.log('messages', await page.locator('.ant-message').allTextContents());
        } else
          await Promise.all([
            page.waitForResponse(
              (response) => response.url().includes(`/${fixture.collection}:list`) && response.status() === 200,
            ),
            page.getByRole('button', { name: /Refresh/ }).click(),
          ]);
        await row.getByText('QA-0001-1', { exact: true }).waitFor();
        await row.getByRole('button', { name: 'Edit cell' }).first().click();
        console.log('editor', node, prefix, await page.locator('.ant-popover:visible').innerText());
        console.log(
          'inputs',
          await page
            .locator('.ant-popover:visible input')
            .evaluateAll((inputs) =>
              inputs.map((input) => ({ type: input.type, value: input.value, placeholder: input.placeholder })),
            ),
        );
        if (process.argv.includes('--probe')) return;
        const editor = page.locator('.ant-popover:visible');
        const input = editor.locator('input').first();
        await input.fill('QA-EDIT-VERIFIED');
        await editor.getByRole('button', { name: 'Submit', exact: true }).click();
        await row.getByText('QA-EDIT-VERIFIED', { exact: true }).waitFor();
        const id = await row.getAttribute('data-row-key');
        const record = (await api(`${fixture.collection}:get`, { filterByTk: id }, undefined, node)).data;
        assert.equal(record.value1, 'QA-EDIT-VERIFIED');
        await page.reload();
        await page.getByText('QA-EDIT-VERIFIED', { exact: true }).waitFor({ timeout: 60000 });
        await api(`${fixture.collection}:update`, { filterByTk: id }, { value1: 'QA-0001-1' }, node);
        await page.goto(base + prefix + 'ja6pdp81gpg');
        await page.locator('.ant-table-row[data-row-key]').first().waitFor({ timeout: 60000 });
        await page.getByRole('button', { name: 'Đối chiếu OCR', exact: true }).first().click();
        await page.locator('.ant-drawer:visible').waitFor({ timeout: 30000 });
        assert.equal(errors.length, 0, errors.join('\n'));
        assert(bundles.some((bundle) => bundle.status === 200));
        results.push({
          node,
          prefix,
          plugins,
          bundles,
          checks: [
            'virtual table',
            'selection',
            'refresh API',
            'quick edit save',
            'API persistence',
            'reload persistence',
            'existing OCR row action popup',
          ],
          errors,
        });
        console.log('PASS', node, prefix);
        await fs.writeFile(
          path.join(__dirname, '../docs/host-smoke.json'),
          JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2),
        );
      } finally {
        await browser.close();
      }
    }
  }
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
