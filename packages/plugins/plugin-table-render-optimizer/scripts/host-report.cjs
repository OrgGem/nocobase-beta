const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { session } = require('./host-session.cjs');
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
}
function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Docker ${args[0]} failed`);
  return result.stdout;
}
async function main() {
  const directory = path.join(__dirname, '../docs');
  const before = JSON.parse(await fs.readFile(path.join(directory, 'host-before.json'), 'utf8'));
  const after = JSON.parse(await fs.readFile(path.join(directory, 'host-after.json'), 'utf8'));
  const fixture = JSON.parse(await fs.readFile(path.join(directory, 'host-fixture.json'), 'utf8'));
  const { api } = await session();
  const collections = await api('collections:list', { filter: { name: fixture.collection } });
  const routes = await api('desktopRoutes:listAccessible');
  const model = await api('flowModels:findOne', { uid: fixture.tableUid });
  const cleanup = {
    collectionRemaining: collections.data.length,
    routeRemaining: routes.data.some((route) => route.schemaUid === fixture.routeUid),
    tableModelRemaining: !!model?.data,
    cleanedAt: fixture.cleanedAt,
  };
  const nodes = [];
  for (const node of ['app1', 'app2']) {
    const container = `nocobase-portal-${node}-1`;
    const inspected = JSON.parse(docker(['inspect', container]))[0];
    const manifest = JSON.parse(
      docker([
        'exec',
        container,
        'node',
        '-e',
        "const fs=require('fs'),c=require('crypto'),p=require.resolve('plugin-table-render-optimizer/package.json'),d=require('path').dirname(p);console.log(JSON.stringify({version:require(p).version,path:p,client:c.createHash('sha256').update(fs.readFileSync(d+'/dist/client/index.js')).digest('hex'),clientV2:c.createHash('sha256').update(fs.readFileSync(d+'/dist/client-v2/index.js')).digest('hex')}))",
      ]),
    );
    const plugins = (await api('pm:listEnabledV2', {}, undefined, node)).data;
    const logs = docker(['logs', '--since', '2026-12-09T14:06:30Z', container]);
    const messages = [];
    for (const line of logs.split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.level === 'error') messages.push(String(entry.message).replace(/#?\d{10,}/g, '<id>'));
      } catch {
        /* Plain log output is excluded from JSON message grouping. */
      }
    }
    nodes.push({
      node,
      health: inspected.State.Health.Status,
      startedAt: inspected.State.StartedAt,
      image: inspected.Config.Image,
      manifest,
      enabled: plugins.some((plugin) => plugin.packageName === 'plugin-table-render-optimizer'),
      errorsSinceHealthy: Object.fromEntries(
        [...new Set(messages)].map((message) => [message, messages.filter((item) => item === message).length]),
      ),
    });
  }
  const comparisons = before.runs.map((run, index) => {
    const next = after.runs[index];
    const elapsedBefore = median(run.pagination.map((item) => item.elapsedMs));
    const elapsedAfter = median(next.pagination.map((item) => item.elapsedMs));
    return {
      route: run.prefix,
      size: run.size,
      elapsedBefore,
      elapsedAfter,
      reductionPercent: (1 - elapsedAfter / elapsedBefore) * 100,
      warmLoadBefore: median(run.loads.slice(1).map((item) => item.elapsedMs)),
      warmLoadAfter: median(next.loads.slice(1).map((item) => item.elapsedMs)),
      apiBefore: run.pagination.every((item) => item.apiMs !== null)
        ? median(run.pagination.map((item) => item.apiMs))
        : null,
      apiAfter: median(next.pagination.map((item) => item.apiMs)),
      responseToPaintBefore: run.pagination.every((item) => item.responseToPaintMs !== null)
        ? median(run.pagination.map((item) => item.responseToPaintMs))
        : null,
      responseToPaintAfter: median(next.pagination.map((item) => item.responseToPaintMs)),
      mountedBefore: run.pagination[0].mountedRows,
      mountedAfter: next.pagination[0].mountedRows,
    };
  });
  await fs.writeFile(
    path.join(directory, 'host-deployment.json'),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        archiveSha256: '68c4ab54a061c2fb86e9f1789e4b1ee29c5e4bea4b822e4944a90b0f2c7af5c4',
        nodes,
        cleanup,
        comparisons,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      {
        nodes: nodes.map(({ node, health, enabled, errorsSinceHealthy }) => ({
          node,
          health,
          enabled,
          errorsSinceHealthy,
        })),
        cleanup,
      },
      null,
      2,
    ),
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
