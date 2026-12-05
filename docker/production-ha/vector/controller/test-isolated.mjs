// Creates a disposable companion stack. Never reads the live .env or touches the portal project.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse, stringify } from 'yaml';

const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = await mkdtemp(join(tmpdir(), 'vector-feature-test-'));
const project = `vector-feature-test-${randomBytes(6).toString('hex')}`;
const composePath = join(directory, 'compose.yml');
const managerToken = randomBytes(32).toString('hex');
const ingestToken = randomBytes(32).toString('hex');
const configuration = parse(await readFile(join(root, 'compose.yml'), 'utf8'));
configuration.name = project;
configuration.networks = { telemetry: { internal: true }, fixture_access: {} };
configuration.secrets.vector_ingest.file = join(directory, 'ingest-token');
const services = configuration.services;
services.db.environment.POSTGRES_PASSWORD = randomBytes(32).toString('hex');
services.controller.build = services['docker-reader'].build = join(root, 'controller');
services.controller.image = services['docker-reader'].image = 'nocobase-vector-controller:0.2.0-test';
services.controller.environment = {
  PGHOST: 'vector-log-db',
  PGDATABASE: 'vector',
  PGUSER: 'vector',
  PGPASSWORD: services.db.environment.POSTGRES_PASSWORD,
  VECTOR_CONTAINER: `${project}-vector`,
  VECTOR_PROJECT: project,
  VECTOR_SOURCE_PROJECT: `${project}-application`,
  VECTOR_RETENTION_DAYS: '1',
  VECTOR_MANAGER_TOKEN: managerToken,
  VECTOR_INGEST_TOKEN: ingestToken,
};
services.controller.volumes = [
  '/var/run/docker.sock:/var/run/docker.sock:ro',
  'vector-config:/etc/vector',
  { type: 'bind', source: join(root, 'vector.yaml'), target: '/defaults/vector.yaml', read_only: true },
];
services.controller.networks = ['telemetry', 'fixture_access'];
services.controller.ports = ['127.0.0.1::8790'];
services['docker-reader'].environment.VECTOR_SOURCE_PROJECT = `${project}-application`;
services.vector.image =
  'ghcr.io/vectordotdev/vector:0.63.0-debian@sha256:66a72f7c2ba5e0a8a188cf8d5ea50eb7f9802b24150190fed33e577eb60bba54';
services.vector.container_name = `${project}-vector`;
services.vector.environment.VECTOR_LOG = 'warn';
await writeFile(join(directory, 'ingest-token'), ingestToken, { mode: 0o600 });
await writeFile(composePath, stringify(configuration), { mode: 0o600 });
async function docker(args) {
  return (
    await execute('docker', args, { windowsHide: true, timeout: 240000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout.trim();
}
const compose = (args) => docker(['compose', '-f', composePath, '-p', project, ...args]);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let base;
async function api(path, body, expected = 200) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${managerToken}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120000),
  });
  assert.equal(response.status, expected, `${path}: HTTP ${response.status}`);
  return response.json();
}
try {
  console.log('Starting isolated companion fixture:', project);
  await compose(['up', '-d', '--build', '--wait', '--wait-timeout', '120']);
  base = 'http://' + (await compose(['port', 'controller', '8790']));
  for (let attempt = 0; attempt < 30; attempt++) {
    if ((await api('/overview')).vectorHealthy) break;
    if (attempt === 29) throw new Error('Fixture Vector health timeout');
    await pause(1000);
  }
  const initial = await api('/config');
  assert.equal(initial.history.length, 1);
  assert.equal((await api('/config/validate', { yaml: initial.yaml })).valid, true);
  await api(
    '/config/validate',
    { yaml: initial.yaml.replace('http://controller:8790/ingest', 'https://outside/ingest') },
    400,
  );
  await api(
    '/config/validate',
    { yaml: initial.yaml.replace('.event_id = sha2', '.event_id = invalid_function') },
    400,
  );
  assert.equal((await api('/config')).hash, initial.hash);
  console.log('Validated syntax/topology and rejected protected destination changes.');
  const yaml = initial.yaml.replace('max_events: 100', 'max_events: 50');
  const input = { yaml, baseHash: initial.hash, requestId: randomUUID(), actor: 'isolated-test' };
  assert.equal((await api('/config/apply', input)).status, 'applied');
  assert.equal((await api('/config/apply', input)).status, 'applied');
  const changed = await api('/config');
  assert.equal(changed.yaml, yaml);
  await api('/config/apply', { ...input, requestId: randomUUID() }, 409);
  assert.equal(
    (
      await api('/config/rollback', {
        revision: initial.history[0].request_id,
        baseHash: changed.hash,
        requestId: randomUUID(),
        actor: 'isolated-test',
      })
    ).status,
    'applied',
  );
  assert.equal((await api('/config')).yaml, initial.yaml);
  console.log('Applied, deduplicated, rejected stale revision and restored baseline using real Docker/PostgreSQL.');
  await compose(['restart', 'controller']);
  base = 'http://' + (await compose(['port', 'controller', '8790']));
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await api('/health');
      break;
    } catch {
      if (attempt === 29) throw new Error('Fixture controller restart timeout');
      await pause(500);
    }
  }
  assert.equal((await api('/config')).history.length, 3);
  assert.equal((await api('/overview')).vectorHealthy, true);
  console.log('History persisted across controller restart; Vector healthy. Isolated integration checks passed.');
} catch (error) {
  // Do not dump command environments or generated credentials on a failed fixture.
  console.error(safe(error.stderr || error.message));
  console.error(safe(await compose(['logs', '--tail', '20', 'controller', 'vector'])));
  process.exitCode = 1;
} finally {
  await cleanup();
}

function safe(value) {
  let output = String(value);
  for (const secret of [managerToken, ingestToken, services.db.environment.POSTGRES_PASSWORD])
    output = output.replaceAll(secret, '[REDACTED]');
  return output;
}

async function cleanup() {
  if (!/^vector-feature-test-[a-f0-9]{12}$/.test(project)) throw new Error('Unsafe fixture project');
  await compose(['down', '--remove-orphans']);
  const volumes = (await docker(['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`]))
    .split(/\r?\n/)
    .filter(Boolean);
  for (const volume of volumes) {
    const details = JSON.parse(await docker(['volume', 'inspect', volume]))[0];
    if (details.Labels?.['com.docker.compose.project'] !== project) throw new Error('Unsafe fixture volume');
    await docker(['volume', 'rm', volume]);
  }
  const absolute = resolve(directory);
  if (!absolute.startsWith(resolve(tmpdir()) + sep) || !absolute.split(sep).at(-1).startsWith('vector-feature-test-'))
    throw new Error('Unsafe fixture directory');
  await rm(absolute, { recursive: true, force: true });
  console.log('Removed only the isolated fixture containers, volumes and temporary files.');
}
