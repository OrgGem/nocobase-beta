// Run with node --test scripts/__tests__/readiness.test.cjs and Docker Compose v2.
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');

test('both app health checks require an explicit ready response from Cluster Manager', async (t) => {
  const file = resolve(__dirname, '../../docker-compose.haproxy.yml');
  const config = execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], {
    env: { ...process.env, APP_KEY: 'test', DB_PASSWORD: 'test' },
    encoding: 'utf8',
  });
  const { app1, app2 } = JSON.parse(config).services;
  assert.deepEqual(app1.healthcheck.test, app2.healthcheck.test);
  const [cmd, exe, flag, probe] = app1.healthcheck.test;
  assert.deepEqual([cmd, exe, flag], ['CMD', 'node', '-e']);

  for (const [code, body, ready] of [
    [404, '{}', false],
    [503, '{"status":"ready"}', false],
    [200, 'invalid JSON', false],
    [200, '{"status":"not-ready"}', false],
    [200, '{"status":"ready"}', true],
    [200, '{"data":{"status":"ready"}}', true],
  ]) {
    await t.test(`${code} ${body}`, async (t) => {
      const paths = [];
      const server = createServer((req, res) => {
        paths.push(req.url);
        if (req.url === '/api/app:getInfo') return res.writeHead(200).end('{}');
        res.writeHead(code).end(body);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => server.close());
      const localProbe = probe.replaceAll('127.0.0.1:13000', `127.0.0.1:${server.address().port}`);
      const result = promisify(execFile)(process.execPath, ['-e', localProbe], { timeout: 5000 });
      if (ready) await result;
      else await assert.rejects(result, { code: 1 });
      assert.deepEqual(paths, ['/api/clusterManagerHealth:readiness']);
    });
  }
});
