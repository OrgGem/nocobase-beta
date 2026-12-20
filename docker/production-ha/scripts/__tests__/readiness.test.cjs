// Run with node --test scripts/__tests__/readiness.test.cjs and Docker Compose v2.
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { resolve } = path;
const { test } = require('node:test');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

function renderCompose(extraEnv = {}) {
  const file = resolve(__dirname, '../../docker-compose.haproxy.yml');
  const config = execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], {
    env: { ...process.env, APP_KEY: 'test', DB_PASSWORD: 'test', ...extraEnv },
    encoding: 'utf8',
  });
  return JSON.parse(config);
}

function extractPgStartupGate(appCommand) {
  // docker compose config re-escapes literal $ as $$ for round-tripping.
  const raw = appCommand.replace(/\$\$/g, '$');
  const match = raw.match(/cat > \/tmp\/pg-startup-gate\.cjs << 'GATEEOF'\r?\n([\s\S]*?)\r?\nGATEEOF/);
  assert.ok(match, 'Expected inline /tmp/pg-startup-gate.cjs heredoc in x-app command');
  return match[1];
}

test('all three app health checks require an explicit ready response from Cluster Manager', async (t) => {
  const { app1, app2, app3 } = renderCompose().services;
  for (const app of [app1, app2, app3]) {
    assert.equal(app.environment.SKIP_SAME_VERSION_UPGRADE, 'true');
    assert.equal(app.environment.PG_STARTUP_LOCK_ENABLED, 'true');
  }
  assert.deepEqual(app1.healthcheck.test, app2.healthcheck.test);
  assert.deepEqual(app1.healthcheck.test, app3.healthcheck.test);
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
      const result = execFileAsync(process.execPath, ['-e', localProbe], { timeout: 5000 });
      if (ready) await result;
      else await assert.rejects(result, { code: 1 });
      assert.deepEqual(paths, ['/api/clusterManagerHealth:readiness']);
    });
  }
});

test('single-app init mode disables app2 and app3, allows local lock adapter, and probes /api/app:getInfo', async (t) => {
  const { app1, app2, app3, haproxy } = renderCompose({
    NOCOBASE_INIT_MODE: 'true',
    APP2_REPLICAS: '0',
    APP3_REPLICAS: '0',
    LOCK_ADAPTER_DEFAULT: 'local',
    SKIP_SAME_VERSION_UPGRADE: 'false',
  }).services;

  assert.equal(app1.environment.NOCOBASE_INIT_MODE, 'true');
  assert.equal(app1.environment.LOCK_ADAPTER_DEFAULT, 'local');
  assert.equal(app1.environment.SKIP_SAME_VERSION_UPGRADE, 'false');
  assert.equal(app2.deploy.replicas, 0);
  assert.equal(app3.deploy.replicas, 0);
  assert.equal(haproxy.environment.NOCOBASE_INIT_MODE, 'true');

  const [, , , probe] = app1.healthcheck.test;
  for (const [code, body, healthy] of [
    [503, '{"data":{"version":"2.2.52"}}', false],
    [404, '{}', false],
    [200, 'invalid JSON', false],
    [200, '{}', false],
    [200, '{"data":{"version":""}}', false],
    [200, '{"data":{"version":"2.2.52"}}', true],
    [200, '{"version":"2.2.52"}', true],
  ]) {
    await t.test(`init probe ${code} ${body}`, async (t) => {
      const paths = [];
      const server = createServer((req, res) => {
        paths.push(req.url);
        res.writeHead(code).end(body);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => server.close());
      const localProbe = probe.replaceAll('127.0.0.1:13000', `127.0.0.1:${server.address().port}`);
      const result = execFileAsync(process.execPath, ['-e', localProbe], {
        env: { ...process.env, NOCOBASE_INIT_MODE: 'true' },
        timeout: 5000,
      });
      if (healthy) await result;
      else await assert.rejects(result, { code: 1 });
      assert.deepEqual(paths, ['/api/app:getInfo']);
    });
  }
});

test('pg_advisory_lock startup gate serializes 3 concurrent nodes across install, upgrade, same-version, and .upgrading marker', async (t) => {
  const { app1 } = renderCompose().services;
  const gateSource = extractPgStartupGate(app1.command[0]);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-pg-gate-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const gateFile = path.join(tmpRoot, 'pg-startup-gate.cjs');
  fs.writeFileSync(gateFile, gateSource, 'utf8');
  await execFileAsync(process.execPath, ['--check', gateFile]);

  // Preload shim intercepts pg, @nocobase/server/package.json, and child_process.spawn
  // to run 3 real concurrent child processes against a shared atomic lock + mock DB state.
  const preloadFile = path.join(tmpRoot, 'preload.cjs');
  fs.writeFileSync(
    preloadFile,
    `
'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const stateFile = process.env.TEST_STATE_FILE;
const lockDir = process.env.TEST_LOCK_DIR;
const pkgVersion = process.env.TEST_PKG_VERSION;
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s), 'utf8');

class MockClient extends EventEmitter {
  constructor() { super(); this.held = false; }
  async connect() {}
  async end() {
    if (this.held) {
      this.held = false;
      try { fs.rmdirSync(lockDir); } catch (_err) {}
    }
  }
  async query(sql, params) {
    if (sql.includes('pg_try_advisory_lock')) {
      try {
        fs.mkdirSync(lockDir);
        this.held = true;
        return { rows: [{ locked: true }] };
      } catch (err) {
        if (err && err.code === 'EEXIST') return { rows: [{ locked: false }] };
        throw err;
      }
    }
    if (sql.includes('pg_advisory_unlock')) {
      if (this.held) {
        this.held = false;
        try { fs.rmdirSync(lockDir); } catch (_err) {}
      }
      return { rows: [{ pg_advisory_unlock: true }] };
    }
    if (sql.includes('information_schema.tables')) {
      const s = readState();
      return { rows: s.installed ? [{ table_name: 'applicationVersion' }] : [] };
    }
    if (sql.includes('SELECT value FROM')) {
      const s = readState();
      return { rows: s.dbVersion ? [{ value: s.dbVersion }] : [] };
    }
    throw new Error('Unexpected SQL: ' + sql + ' params=' + JSON.stringify(params));
  }
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '/app/nocobase/node_modules/pg') return { Client: MockClient };
  if (request === '/app/nocobase/node_modules/@nocobase/server/package.json') return { version: pkgVersion };
  const mod = origLoad.apply(this, arguments);
  if (request === 'child_process') {
    return Object.assign({}, mod, {
      spawn: (cmd, args) => {
        const child = new EventEmitter();
        child.pid = 999999;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        setTimeout(() => {
          const s = readState();
          s.calls.push({ node: process.env.TEST_NODE_NAME, cmd, args });
          s.installed = true;
          s.dbVersion = pkgVersion;
          writeState(s);
          const msg = args.includes('install')
            ? 'app installed successfully [v' + pkgVersion + ']\\n'
            : 'NocoBase has been upgraded to v' + pkgVersion + '\\n';
          child.stdout.emit('data', Buffer.from(msg));
          child.emit('exit', 0, null);
        }, 80);
        return child;
      },
    });
  }
  return mod;
};
`,
    'utf8',
  );

  async function runScenario(name, initialState, pkgVersion, extraFiles = []) {
    const dir = path.join(tmpRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    const stateFile = path.join(dir, 'state.json');
    const lockDir = path.join(dir, 'advisory.lock');
    fs.writeFileSync(stateFile, JSON.stringify({ ...initialState, calls: [] }), 'utf8');
    for (const rel of extraFiles) fs.writeFileSync(path.join(dir, rel), '1', 'utf8');

    await Promise.all(
      ['app1', 'app2', 'app3'].map((nodeName) =>
        execFileAsync(process.execPath, ['-r', preloadFile, gateFile], {
          env: {
            ...process.env,
            STORAGE_PATH: dir,
            DB_DATABASE: 'nocobase_portal',
            APP_NAME: 'main',
            SKIP_SAME_VERSION_UPGRADE: 'true',
            PG_STARTUP_LOCK_POLL_MS: '25',
            PG_STARTUP_LOCK_TIMEOUT_SEC: '15',
            TEST_STATE_FILE: stateFile,
            TEST_LOCK_DIR: lockDir,
            TEST_PKG_VERSION: pkgVersion,
            TEST_NODE_NAME: nodeName,
          },
          timeout: 15000,
        }),
      ),
    );
    assert.equal(fs.existsSync(lockDir), false, 'Advisory lock must be released after all 3 nodes finish');
    return { state: JSON.parse(fs.readFileSync(stateFile, 'utf8')), dir };
  }

  await t.test('fresh DB with 3 concurrent nodes runs install exactly once', async () => {
    const { state } = await runScenario('fresh', { installed: false, dbVersion: null }, '2.2.52');
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0].args, ['nocobase', 'install']);
    assert.equal(state.dbVersion, '2.2.52');
  });

  await t.test('version upgrade with 3 concurrent nodes runs upgrade exactly once', async () => {
    const { state } = await runScenario('upgrade', { installed: true, dbVersion: '2.2.52' }, '2.2.60');
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0].args, ['nocobase', 'upgrade']);
    assert.equal(state.dbVersion, '2.2.60');
  });

  await t.test('same-version restart with 3 concurrent nodes skips install and upgrade on all 3', async () => {
    const { state } = await runScenario('same-version', { installed: true, dbVersion: '2.2.52' }, '2.2.52');
    assert.equal(state.calls.length, 0);
  });

  await t.test('.upgrading marker with 3 concurrent nodes runs forced upgrade once and clears marker', async () => {
    const { state, dir } = await runScenario('marker', { installed: true, dbVersion: '2.2.52' }, '2.2.52', ['.upgrading']);
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0].args, ['nocobase', 'upgrade']);
    assert.equal(fs.existsSync(path.join(dir, '.upgrading')), false);
  });
});
