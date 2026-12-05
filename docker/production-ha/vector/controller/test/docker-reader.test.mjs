import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDockerReader, scopedPath } from '../docker-reader.mjs';

let server;
afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('read-only Docker compatibility proxy', () => {
  it('rewrites API routes and replaces arbitrary label filters with the configured project', () => {
    const result = scopedPath(
      '/v1.52/containers/json?filters=%7B%22label%22:%5B%22secret-project%22%5D%7D',
      'nocobase-portal',
    );
    const url = new URL(result.path, 'http://reader');
    assert.equal(url.pathname, '/containers/json');
    assert.deepEqual(JSON.parse(url.searchParams.get('filters')), {
      label: ['com.docker.compose.project=nocobase-portal'],
    });
    for (const path of ['/containers/create', '/containers/db/logs', '/images/json', '/volumes', '/exec/id/json']) {
      assert.throws(() => scopedPath(path, 'nocobase-portal'));
    }
  });

  it('blocks mutations and foreign containers, omits secrets from inspect', async () => {
    let project = 'foreign';
    server = createDockerReader('nocobase-portal', async () => ({
      Id: 'a'.repeat(64),
      Name: '/app',
      Created: '2026-12-03T00:00:00Z',
      Config: { Labels: { 'com.docker.compose.project': project }, Env: ['SECRET=hidden'], Image: 'app' },
      HostConfig: { Privileged: true },
    }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(`${base}/v1.52/containers/create`, { method: 'POST' })).status, 405);
    const path = `/v1.52/containers/${'a'.repeat(64)}/json`;
    assert.equal((await fetch(base + path)).status, 403);
    project = 'nocobase-portal';
    const result = await fetch(base + path);
    assert.equal(result.status, 200);
    const body = await result.text();
    assert.doesNotMatch(body, /SECRET|Env|HostConfig/);
    assert.match(body, /nocobase-portal/);
  });
});
