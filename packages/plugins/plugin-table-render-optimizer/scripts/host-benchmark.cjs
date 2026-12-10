const fs = require('node:fs/promises');
const path = require('node:path');
const { session } = require('./host-session.cjs');
async function main() {
  const phase = process.argv[2];
  if (!['before', 'after'].includes(phase)) throw new Error('Expected before or after');
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, '../docs/host-fixture.json'), 'utf8'));
  const { api, base, browserContext } = await session();
  const result = {
    phase,
    measuredAt: new Date().toISOString(),
    viewport: '1440x1000',
    rows: 1000,
    columns: 20,
    runs: [],
  };
  const output = path.join(__dirname, `../docs/host-${phase}.json`);
  for (const size of [20, 100, 200]) {
    const model = (await api('flowModels:findOne', { uid: fixture.tableUid })).data;
    model.stepParams.tableSettings.pageSize = { pageSize: size };
    await api('flowModels:save', {}, model);
    for (const prefix of ['/v/admin/', '/admin/']) {
      const { browser, context } = await browserContext();
      try {
        await context.addInitScript(() => {
          performance.setResourceTimingBufferSize(10000);
          window.__qaLongTasks = [];
          new PerformanceObserver((list) =>
            window.__qaLongTasks.push(
              ...list.getEntries().map((entry) => ({ start: entry.startTime, duration: entry.duration })),
            ),
          ).observe({ type: 'longtask', buffered: true });
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error' && !message.text().includes('404')) errors.push(message.text());
        });
        page.on('response', (response) => {
          if (response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
        });
        const measure = async (expected, start) => {
          await page.waitForFunction(
            (text) => document.querySelector('.ant-table-row[data-row-key]')?.textContent.includes(text),
            expected,
            { timeout: 90000 },
          );
          return page.evaluate(
            async ({ collection, start }) => {
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const end = performance.now();
              const entries = performance
                .getEntriesByType('resource')
                .filter((entry) => entry.name.includes(`/api/${collection}:list`) && entry.startTime >= start);
              const request = entries[entries.length - 1];
              const tasks = window.__qaLongTasks.filter((entry) => entry.start >= start && entry.start <= end);
              return {
                elapsedMs: end - start,
                apiMs: request ? request.responseEnd - request.startTime : null,
                responseToPaintMs: request ? end - request.responseEnd : null,
                requests: entries.length,
                mountedRows: document.querySelectorAll('.ant-table-row[data-row-key]').length,
                nodes: document.getElementsByTagName('*').length,
                virtual: !!document.querySelector('.ant-table-tbody-virtual'),
                longTasks: tasks.length,
                longTaskMs: tasks.reduce((sum, task) => sum + task.duration, 0),
              };
            },
            { collection: fixture.collection, start },
          );
        };
        const run = { prefix, size, loads: [], pagination: [], errors };
        for (let repeat = 0; repeat < 3; repeat++) {
          await page.goto(base + prefix + fixture.routeUid, { waitUntil: 'domcontentloaded', timeout: 90000 });
          run.loads.push({ cache: repeat ? 'warm' : 'cold', ...(await measure('QA-0001-1', 0)) });
        }
        for (let repeat = 0; repeat < 6; repeat++) {
          const next = repeat % 2 === 0;
          const start = await page.evaluate((next) => {
            const start = performance.now();
            document.querySelector(next ? '.ant-pagination-next button' : '.ant-pagination-prev button').click();
            return start;
          }, next);
          run.pagination.push(await measure(`QA-${String(next ? size + 1 : 1).padStart(4, '0')}-1`, start));
        }
        result.runs.push(run);
        await fs.writeFile(output, JSON.stringify(result, null, 2));
        console.log(
          JSON.stringify({
            phase,
            prefix,
            size,
            load: run.loads.map((entry) => Math.round(entry.elapsedMs)),
            page: run.pagination.map((entry) => Math.round(entry.elapsedMs)),
            render: run.pagination.map((entry) => Math.round(entry.responseToPaintMs)),
            rows: run.pagination[0].mountedRows,
            errors,
          }),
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
