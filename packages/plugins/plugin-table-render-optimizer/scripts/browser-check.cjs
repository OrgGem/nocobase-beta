const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'table-optimizer-'));
  const server = http.createServer(async (req, res) => {
    const asset = req.url === '/fixture.js' ? 'fixture.js' : req.url === '/fixture.css' ? 'fixture.css' : null;
    res.setHeader('content-type', asset?.endsWith('.js') ? 'application/javascript' : asset ? 'text/css' : 'text/html');
    res.end(
      asset
        ? await fs.readFile(path.join(temp, asset))
        : '<html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>',
    );
  });
  let browser;
  try {
    await esbuild.build({
      entryPoints: [path.join(__dirname, 'browser-fixture.tsx')],
      outfile: path.join(temp, 'fixture.js'),
      bundle: true,
      minify: true,
      alias: { 'react-dom/client': require.resolve('react-dom/profiling') },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium
      .launch({ channel: 'chrome', headless: true })
      .catch(() => chromium.launch({ headless: true }));
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const configure = (options) => page.evaluate((options) => window.configure(options), options);
    await configure({ count: 1000, virtual: true, drag: true, edit: true, tree: true });
    const rowCount = await page.locator('.ant-table-row[data-row-key]').count();
    assert(rowCount <= 60 && rowCount > 0, `Expected bounded rows; received ${rowCount}`);
    await page.locator('[data-row-key="row-0"] .ant-table-row-expand-icon').click();
    await page.locator('[data-row-key="child-0"]').waitFor();
    await page.locator('[data-row-key="row-0"] input[type="checkbox"]').check();
    assert((await page.evaluate(() => window.changes.selection)).includes('row-0'));
    await page.locator('[data-row-key="row-0"]').getByRole('button', { name: 'Edit cell' }).click();
    await page.getByRole('textbox', { name: 'Edited record' }).fill('unsaved text');
    await page.locator('.ant-table-tbody-virtual-holder').evaluate((element) => {
      element.scrollTop = 15000;
      element.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-row-key="row-0"]').count(), 0);
    assert.equal(await page.getByRole('textbox', { name: 'Edited record' }).inputValue(), 'unsaved text');
    await page.getByRole('button', { name: 'Close editor' }).click();

    await configure({ count: 20, virtual: true, drag: true });
    const handle = page.locator('[data-row-key="row-0"]').getByRole('button', { name: 'Move row' });
    await handle.focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    assert((await page.evaluate(() => window.changes.moves.length)) > 0, 'Keyboard drag must invoke move');
    const first = await handle.boundingBox();
    const last = await page.locator('[data-row-key="row-4"]').boundingBox();
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.x + 40, last.y + last.height / 2, { steps: 15 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert((await page.evaluate(() => window.changes.moves.length)) >= 2, 'Pointer drag must invoke move');

    await configure({ count: 100, virtual: true, drag: true });
    await page.locator('[data-row-key="row-0"]').getByRole('button', { name: 'Move row' }).focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    for (let index = 0; index < 30; index++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(60);
    }
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    const longMove = await page.evaluate(() => window.changes.moves.at(-1));
    assert(
      longMove?.[0] === 'row-0' && Number(longMove[1].replace('row-', '')) >= 20,
      `Keyboard must cross the virtual window: ${JSON.stringify(longMove)}`,
    );

    // 2D horizontal column virtualization + fixed header alignment + in-page vertical scroll latency & blank-cell verification.
    await configure({ count: 200, cols: 50, virtual: true });
    const initialCellsPerRow = await page
      .locator('.ant-table-row[data-row-key="row-0"] [role="cell"]')
      .count();
    assert(
      initialCellsPerRow > 0 && initialCellsPerRow <= 22,
      `Expected horizontally bounded cells on 50-column table; received ${initialCellsPerRow}`,
    );
    const headerBefore = await page.evaluate(() => {
      const ths = Array.from(document.querySelectorAll('.ant-table-header th'));
      const col0Th = ths.find((th) => th.textContent?.trim() === 'Column 0');
      const col49Th = ths.find((th) => th.textContent?.trim() === 'Column 49');
      const row0 = document.querySelector('.ant-table-row[data-row-key="row-0"]');
      return {
        col0X: Math.round(col0Th?.getBoundingClientRect().x ?? -1),
        col49X: Math.round(col49Th?.getBoundingClientRect().x ?? -1),
        row0H: Math.round(row0?.getBoundingClientRect().height ?? -1),
      };
    });
    await page.locator('.ant-table-tbody-virtual-holder').evaluate((element) => {
      element.scrollLeft = 3600;
      element.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(100);
    const headerAfter = await page.evaluate(() => {
      const ths = Array.from(document.querySelectorAll('.ant-table-header th'));
      const col0Th = ths.find((th) => th.textContent?.trim() === 'Column 0');
      const col49Th = ths.find((th) => th.textContent?.trim() === 'Column 49');
      const row0 = document.querySelector('.ant-table-row[data-row-key="row-0"]');
      const bodyCells = Array.from(row0?.querySelectorAll('[role="cell"]') || []);
      return {
        col0X: Math.round(col0Th?.getBoundingClientRect().x ?? -1),
        col49X: Math.round(col49Th?.getBoundingClientRect().x ?? -1),
        bodyCol0X: Math.round(bodyCells[1]?.getBoundingClientRect().x ?? -1),
        bodyCol49X: Math.round(bodyCells[bodyCells.length - 1]?.getBoundingClientRect().x ?? -1),
        row0H: Math.round(row0?.getBoundingClientRect().height ?? -1),
      };
    });
    assert(
      Math.abs(headerAfter.col0X - headerBefore.col0X) <= 1 &&
        Math.abs(headerAfter.col0X - headerAfter.bodyCol0X) <= 1 &&
        Math.abs(headerAfter.col49X - headerBefore.col49X) <= 1 &&
        Math.abs(headerAfter.col49X - headerAfter.bodyCol49X) <= 1,
      `Fixed headers must stay pinned and aligned with body cells: before=${JSON.stringify(headerBefore)} after=${JSON.stringify(headerAfter)}`,
    );
    assert.equal(
      headerAfter.row0H,
      headerBefore.row0H,
      `Row height must remain stable during horizontal scroll: ${headerBefore.row0H} -> ${headerAfter.row0H}`,
    );
    const scrolledColText = await page.locator('.ant-table-row[data-row-key="row-0"]').textContent();
    assert(
      scrolledColText?.includes('row-0') && scrolledColText?.includes('32:0:0') && scrolledColText?.includes('49:0:0'),
      `Horizontal scroll must pin fixed columns and reveal middle columns: ${scrolledColText}`,
    );

    await configure({ count: 1000, cols: 20, virtual: true });
    const scrollMetrics = await page.evaluate(async () => {
      const holder = document.querySelector('.ant-table-tbody-virtual-holder');
      const longTasks = [];
      const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries()));
      observer.observe({ type: 'longtask' });
      const stepMs = [];
      let blankCells = 0;
      for (let step = 1; step <= 15; step++) {
        const start = performance.now();
        holder.scrollTop = step * 1200;
        holder.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        stepMs.push(performance.now() - start);
        const rows = holder.querySelectorAll('.ant-table-row[data-row-key]');
        for (const row of rows) {
          const cells = row.querySelectorAll('[role="cell"]');
          for (let c = 1; c < cells.length; c++) {
            if (!cells[c].textContent.trim()) blankCells++;
          }
        }
      }
      observer.disconnect();
      stepMs.sort((a, b) => a - b);
      return {
        medianStepMs: stepMs[Math.floor(stepMs.length / 2)],
        p95StepMs: stepMs[Math.min(stepMs.length - 1, Math.floor(stepMs.length * 0.95))],
        longTasks: longTasks.length,
        blankCells,
      };
    });
    console.log(JSON.stringify({ scrollMetrics, initialCellsPerRow }));
    assert.equal(scrollMetrics.blankCells, 0, 'In-page scrolling must not produce blank cells');
    assert.equal(scrollMetrics.longTasks, 0, `In-page scrolling produced long tasks: ${scrollMetrics.longTasks}`);

    const results = [];
    for (const count of [20, 50, 100, 500, 1000]) {
      const modes = {};
      for (const virtual of [false, true]) {
        const samples = [];
        for (let iteration = 0; iteration < 25; iteration++) {
          const duration = await configure({ count, virtual, revision: iteration });
          if (iteration >= 5) samples.push(duration);
        }
        const paints = samples.map((sample) => sample.paintMs).sort((a, b) => a - b);
        const renders = samples.map((sample) => sample.reactRenderMs).sort((a, b) => a - b);
        modes[virtual ? 'virtual' : 'nonvirtual'] = {
          medianMs: paints[10],
          p95Ms: paints[18],
          medianReactRenderMs: renders[10],
          p95ReactRenderMs: renders[18],
          longTasks: samples.reduce((sum, sample) => sum + sample.longTasks, 0),
          longTaskMs: samples.reduce((sum, sample) => sum + sample.longTaskMs, 0),
          mountedRows: await page.locator('.ant-table-row[data-row-key]').count(),
        };
      }
      results.push({ count, ...modes, reduction: 1 - modes.virtual.medianMs / modes.nonvirtual.medianMs });
      console.log(JSON.stringify(results[results.length - 1]));
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const memorySnapshot = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(
        metrics
          .filter((metric) => ['JSHeapUsedSize', 'Nodes', 'JSEventListeners'].includes(metric.name))
          .map((metric) => [metric.name, metric.value]),
      );
    };
    const memory = {};
    for (const virtual of [false, true]) {
      for (let i = 0; i < 5; i++) await configure({ count: 100, virtual, revision: i });
      const before = await memorySnapshot();
      for (let i = 5; i < 55; i++) await configure({ count: 100, virtual, revision: i });
      const after = await memorySnapshot();
      memory[virtual ? 'virtual' : 'nonvirtual'] = { before, after };
      assert(after.JSEventListeners <= before.JSEventListeners + 20, 'Event listeners must remain bounded');
      assert(after.JSHeapUsedSize <= before.JSHeapUsedSize * 1.2 + 2000000, 'Renderer memory must remain bounded');
    }
    assert.deepEqual(errors, [], 'Browser errors');
    const report = {
      date: new Date().toISOString(),
      browser: browser.version(),
      scope:
        'Isolated production profiling React/AntD renderer with synthetic field cells; not a full NocoBase host benchmark or API measurement. Paint time is a two-requestAnimationFrame proxy. Warmup: 5; samples: 20; memory: 50 updates with forced GC.',
      interactions: [
        'bounded DOM',
        'horizontal column virtualization',
        'in-page scroll zero blank cells',
        'tree expand',
        'selection',
        'editor survives row unmount',
        'keyboard drag across virtual windows',
        'pointer drag',
      ],
      initialMountedRows: rowCount,
      initialCellsPerRowOn50Cols: initialCellsPerRow,
      scrollMetrics,
      results,
      memory,
      errors,
    };
    await fs.mkdir(path.join(__dirname, '../docs'), { recursive: true });
    await fs.writeFile(path.join(__dirname, '../docs/browser-results.json'), JSON.stringify(report, null, 2) + '\n');
    for (const result of results.filter((result) => result.count >= 100)) {
      assert(result.reduction >= 0.4, `Render target missed for ${result.count} rows`);
      assert(result.virtual.p95Ms <= result.nonvirtual.p95Ms, `p95 regressed for ${result.count} rows`);
    }
    const small = results[0];
    assert(
      small.virtual.medianMs - small.nonvirtual.medianMs <= Math.max(20, small.nonvirtual.medianMs * 0.1),
      'Small table regression',
    );
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    assert(path.resolve(temp).startsWith(path.resolve(os.tmpdir()) + path.sep + 'table-optimizer-'));
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(String(error).split('\n').slice(0, 24).join('\n'));
  process.exitCode = 1;
});
