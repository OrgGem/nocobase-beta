import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../api.mjs';

const managerToken = 'm'.repeat(64);
const ingestToken = 'i'.repeat(64);
let server;
afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
async function start(db, docker = {}, configuration) {
  server = createApi({ db, docker, configuration, managerToken, ingestToken, retentionDays: 7 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
function post(token, body) {
  return { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) };
}

describe('controller HTTP boundary', () => {
  it('protects configuration with management auth and serializes it with control operations', async () => {
    let release;
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const base = await start(
      {},
      {},
      {
        get: async () => ({ yaml: 'safe' }),
        validate: async () => {
          entered();
          await pending;
          return { valid: true };
        },
      },
    );
    assert.equal((await fetch(`${base}/config`)).status, 401);
    assert.equal((await fetch(`${base}/config/validate`, post(ingestToken, { yaml: 'safe' }))).status, 401);
    const validation = fetch(`${base}/config/validate`, post(managerToken, { yaml: 'safe' }));
    await started;
    const control = await fetch(
      `${base}/control`,
      post(managerToken, { operation: 'restart', actor: '42', requestId: '00000000-0000-4000-8000-000000000001' }),
    );
    assert.equal(control.status, 409);
    release();
    assert.equal((await validation).status, 200);
  });
  it('separates ingest from management tokens and forbids unauthenticated reads', async () => {
    const base = await start({
      query: async () => {
        throw new Error('must not reach DB');
      },
    });
    assert.equal((await fetch(`${base}/logs`)).status, 401);
    assert.equal((await fetch(`${base}/logs`, { headers: { authorization: `Bearer ${ingestToken}` } })).status, 401);
    assert.equal((await fetch(`${base}/ingest`, post(managerToken, []))).status, 401);
    assert.equal(
      (await fetch(`${base}/control`, { headers: { authorization: `Bearer ${managerToken}` } })).status,
      404,
    );
  });
  it('does not acknowledge ingestion until the database succeeds', async () => {
    let stored;
    let fail = true;
    const base = await start({
      query: async (_sql, params) => {
        if (fail) throw new Error('secret database password');
        stored = JSON.parse(params[0]);
        return { rowCount: 1 };
      },
    });
    const response = await fetch(`${base}/ingest`, post(ingestToken, [{ message: 'password=hidden' }]));
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /secret database/);
    fail = false;
    assert.equal((await fetch(`${base}/ingest`, post(ingestToken, [{ message: 'password=hidden' }]))).status, 200);
    assert.doesNotMatch(stored[0].message, /hidden/);
  });
  it('audits before control and deduplicates a repeated request ID', async () => {
    const history = [];
    let audit;
    const base = await start(
      {
        query: async (sql, params) => {
          if (sql.startsWith('INSERT')) {
            history.push('audit');
            if (audit) return { rowCount: 0 };
            audit = { request_id: params[0], actor: params[1], operation: params[2], status: 'pending' };
            return { rowCount: 1, rows: [audit] };
          }
          if (sql.includes("status='succeeded'")) audit.status = 'succeeded';
          return { rows: [audit] };
        },
      },
      { control: async () => history.push('docker') },
    );
    const command = { operation: 'restart', actor: '1', requestId: '00000000-0000-4000-8000-000000000001' };
    assert.equal((await fetch(`${base}/control`, post(managerToken, command))).status, 200);
    assert.equal((await fetch(`${base}/control`, post(managerToken, command))).status, 200);
    assert.deepEqual(history, ['audit', 'docker', 'audit']);
    assert.equal((await fetch(`${base}/control`, post(managerToken, { ...command, operation: 'stop' }))).status, 409);
  });
  it('fails closed when the audit database is unavailable', async () => {
    let executed = false;
    const base = await start(
      {
        query: async () => {
          throw new Error('database down');
        },
      },
      {
        control: async () => {
          executed = true;
        },
      },
    );
    const response = await fetch(
      `${base}/control`,
      post(managerToken, {
        operation: 'stop',
        actor: '1',
        requestId: '00000000-0000-4000-8000-000000000002',
      }),
    );
    assert.equal(response.status, 503);
    assert.equal(executed, false);
  });
});
