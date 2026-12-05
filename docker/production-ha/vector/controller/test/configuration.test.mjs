import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configHash, createConfiguration, validatePolicy } from '../configuration.mjs';
import { createDocker } from '../docker.mjs';

const baseline = await readFile(new URL('../../vector.yaml', import.meta.url), 'utf8');
const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'vector-config-test-'));
  directories.push(directory);
  const seed = join(directory, 'seed.yaml');
  await writeFile(seed, baseline);
  const rows = new Map();
  let audits = 0;
  let restarts = 0;
  let valid = true;
  let healthy = true;
  const db = {
    query: async (sql, values = []) => {
      if (sql.startsWith('WITH audit')) {
        assert.equal(restarts, 0, 'journal must precede restart');
        audits++;
        rows.set(values[0], {
          request_id: values[0],
          actor: values[1],
          operation: values[2],
          base_hash: values[3],
          hash: values[4],
          yaml: values[5],
          previous_yaml: values[6],
          status: 'pending',
        });
      } else if (sql.startsWith('INSERT INTO vector_config_revisions')) {
        if (!rows.size)
          rows.set(values[0], {
            request_id: values[0],
            actor: 'system',
            operation: 'config.baseline',
            hash: values[1],
            yaml: values[2],
            status: 'applied',
          });
      } else if (sql.startsWith('UPDATE vector_config_revisions SET status=$2')) {
        rows.get(values[0]).status = values[1];
      } else if (sql.startsWith('SELECT')) {
        let selected = [...rows.values()];
        if (sql.includes('WHERE request_id=$1')) selected = selected.filter((row) => row.request_id === values[0]);
        if (sql.includes("WHERE status='pending'")) selected = selected.filter((row) => row.status === 'pending');
        if (sql.includes("status IN ('recovery_required'"))
          selected = selected.filter((row) => row.status === 'recovery_required' || row.status === 'rollback_failed');
        return { rows: selected };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  const options = {
    db,
    directory,
    seed,
    wait: async () => {},
    docker: {
      validateConfig: async () => valid,
      control: async () => {
        restarts++;
      },
    },
    fetcher: async () => ({ ok: healthy || restarts > 1 }),
  };
  const manager = createConfiguration(options);
  await manager.initialize();
  const input = {
    requestId: '00000000-0000-4000-8000-000000000001',
    actor: '42',
    baseHash: configHash(baseline),
    yaml: baseline.replace('max_events: 100', 'max_events: 50'),
  };
  return {
    manager,
    input,
    options,
    rows,
    setValid: (value) => {
      valid = value;
    },
    setHealthy: (value) => {
      healthy = value;
    },
    restarts: () => restarts,
    audits: () => audits,
  };
}

describe('configuration policy and deployment', () => {
  it('allows tuning but rejects destination, secret, Docker proxy, external script and YAML alias changes', () => {
    assert.equal(validatePolicy(baseline.replace('max_events: 100', 'max_events: 50'), baseline), true);
    for (const yaml of [
      baseline.replace('http://controller:8790/ingest', 'https://outside/ingest'),
      baseline.replace('http://docker-reader:2375', 'http://daemon:2375'),
      baseline.replace('path: /run/secrets', 'path: /etc'),
      baseline.replace('type: remap', 'type: lua'),
      baseline.replace('max_events: 100', 'max_events: 200'),
      baseline.replace('.event_id = sha2', '.event_id = get_env_var!'),
      baseline.replace('source: |', 'file: /secret\n    source: |'),
      baseline + '\nextra: &alias [1]\nother: *alias\n',
    ])
      assert.throws(() => validatePolicy(yaml, baseline));
  });
  it('validates before touching the file and rejects stale base hashes', async () => {
    const f = await fixture();
    f.setValid(false);
    await assert.rejects(f.manager.apply(f.input), /Vector validation failed/);
    assert.equal((await f.manager.get()).yaml, baseline);
    assert.equal(f.audits(), 0);
    assert.equal(f.restarts(), 0);
    await assert.rejects(f.manager.apply({ ...f.input, baseHash: '0'.repeat(64) }), /Configuration changed/);
  });
  it('records before restart, applies atomically and deduplicates retries without restarting twice', async () => {
    const f = await fixture();
    assert.equal((await f.manager.apply(f.input)).status, 'applied');
    assert.equal((await f.manager.get()).yaml, f.input.yaml);
    assert.equal((await f.manager.apply(f.input)).status, 'applied');
    assert.equal(f.restarts(), 1);
    await assert.rejects(f.manager.apply({ ...f.input, yaml: baseline }), /Request ID conflict/);
    assert.equal((await f.manager.get()).history.length, 2, 'initial configuration is also restorable');
  });
  it('restores the previous file and restarts on failed health checks', async () => {
    const f = await fixture();
    f.setHealthy(false);
    assert.equal((await f.manager.apply(f.input)).status, 'rolled_back');
    assert.equal((await f.manager.get()).yaml, baseline);
    assert.equal(f.restarts(), 2);
  });
  it('restores the journal after a controller crash and explicitly reports unverified runtime state', async () => {
    const f = await fixture();
    await f.manager.apply(f.input);
    f.rows.get(f.input.requestId).status = 'pending';
    const restarted = createConfiguration(f.options);
    await restarted.initialize();
    const state = await restarted.get();
    assert.equal(state.yaml, baseline);
    assert.equal(state.recoveryRequired, true);
    assert.equal(f.restarts(), 1, 'startup never silently claims the running process reloaded');
  });
  it('restores a selected revision using server-side YAML and fails closed if journaling fails', async () => {
    const f = await fixture();
    const initialId = [...f.rows.keys()][0];
    const result = await f.manager.apply({ ...f.input, revision: initialId, yaml: 'untrusted ignored' }, true);
    assert.equal(result.status, 'applied');
    assert.equal((await f.manager.get()).yaml, baseline);
    const other = await fixture();
    const query = other.options.db.query;
    other.options.db.query = async (sql, values) => {
      if (sql.startsWith('WITH audit')) throw new Error('DB unavailable');
      return query(sql, values);
    };
    await assert.rejects(other.manager.apply(other.input), /DB unavailable/);
    assert.equal(other.restarts(), 0);
    assert.equal((await other.manager.get()).yaml, baseline);
  });
});

it('uses an isolated validator with the inspected image and only the config volume, then removes it', async () => {
  const calls = [];
  const docker = createDocker({ container: 'vector', project: 'test-project' }, async (method, path, body) => {
    calls.push({ method, path, body });
    if (path.endsWith('/json'))
      return {
        Id: 'vector-id',
        Image: 'sha256:pinned',
        State: { Running: false },
        Config: { Labels: { 'com.docker.compose.project': 'test-project', 'com.docker.compose.service': 'vector' } },
        Mounts: [{ Type: 'volume', Destination: '/etc/vector', Name: 'test_config' }],
      };
    if (path === '/containers/create') return { Id: 'validator-id' };
    if (path.includes('/wait')) return { StatusCode: 0 };
    return {};
  });
  assert.equal(await docker.validateConfig(), true);
  const body = calls.find((call) => call.path === '/containers/create').body;
  assert.equal(body.Image, 'sha256:pinned');
  assert.equal(body.HostConfig.NetworkMode, 'none');
  assert.deepEqual(body.HostConfig.Binds, ['test_config:/etc/vector:ro']);
  assert.equal(body.Env, undefined);
  assert.deepEqual(calls.at(-1), { method: 'DELETE', path: '/containers/validator-id?force=true', body: undefined });
});
