import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authorized,
  buildLogQuery,
  normalizeEvent,
  parseLogQuery,
  parseMetrics,
  redact,
  validateControl,
} from '../domain.mjs';
import { createDocker } from '../docker.mjs';

describe('log ingestion and query boundaries', () => {
  it('redacts nested credentials and inline authorization before storage', () => {
    const event = normalizeEvent(
      {
        message: JSON.stringify({ level: 50, message: 'Bearer abc.def secret=xyz', nested: { apiKey: 'hidden' } }),
        timestamp: 'not-a-date',
        label: { 'com.docker.compose.service': 'app1' },
      },
      new Date('2026-12-03T00:00:00Z'),
    );
    assert.equal(event.level, 'error');
    assert.equal(event.service, 'app1');
    assert.equal(event.timestamp, '2026-12-03T00:00:00.000Z');
    assert.doesNotMatch(event.message, /abc\.def|xyz|hidden/);
    assert.match(event.message, /REDACTED/);
    assert.equal(redact('https://user:pass@example.com'), 'https://[REDACTED]@example.com');
  });
  it('preserves a stable event ID across retries and removes NUL', () => {
    const event = { message: 'hello\u0000', timestamp: '2026-12-03T00:00:00.123456Z', container_id: '123' };
    assert.equal(normalizeEvent(event).event_id, normalizeEvent(event).event_id);
    assert.equal(normalizeEvent({ ...event, event_id: 'a'.repeat(64) }).event_id, 'a'.repeat(64));
    assert.equal(normalizeEvent(event).message, 'hello');
    assert.notEqual(
      normalizeEvent(event).event_id,
      normalizeEvent({ ...event, timestamp: '2026-12-03T00:00:00.123457Z' }).event_id,
    );
  });
  it('bounds time, cursor and page size and parameterizes user search', () => {
    for (const params of [
      'limit=10000',
      'cursor=-2',
      'cursor=1%3BDROP',
      'from=bad',
      'level=hack',
      'from=2025-01-01&to=2026-01-01',
    ]) {
      assert.throws(() => parseLogQuery(new URLSearchParams(params)));
    }
    const query = parseLogQuery(new URLSearchParams({ q: "'; DROP TABLE vector_logs; --", limit: '10' }));
    const sql = buildLogQuery(query);
    assert.doesNotMatch(sql.text, /DROP TABLE/);
    assert.ok(sql.values.includes(query.q));
    assert.equal(sql.values.at(-1), 11);
  });
  it('rejects malformed controls and tokens', () => {
    const token = 'a'.repeat(64);
    assert.equal(authorized(`Bearer ${token}`, token), true);
    assert.equal(authorized(`Bearer ${token}x`, token), false);
    assert.equal(authorized('Bearer short', 'short'), false);
    assert.throws(() => validateControl({ operation: 'exec', requestId: 'x', actor: '1' }));
    assert.throws(() => validateControl({ operation: 'stop', requestId: 'x', actor: '1' }));
  });
  it('extracts allowlisted component counters from Prometheus', () => {
    assert.deepEqual(
      parseMetrics('vector_component_sent_events_total{component_id="log_database"} 42\npassword 123\n'),
      [{ name: 'vector_component_sent_events_total', component: 'log_database', value: 42 }],
    );
  });
});

describe('Docker control scope', () => {
  it('refuses a same-name container with a different Compose identity', async () => {
    const calls = [];
    const docker = createDocker({ container: 'vector', project: 'expected' }, async (...args) => {
      calls.push(args);
      return { Config: { Labels: { 'com.docker.compose.project': 'other' } } };
    });
    await assert.rejects(() => docker.control('stop'), /identity mismatch/);
    assert.equal(calls.length, 1);
  });
  it('uses the inspected immutable ID and an allowlisted operation', async () => {
    const calls = [];
    const docker = createDocker({ container: 'vector', project: 'expected' }, async (...args) => {
      calls.push(args);
      return {
        Id: 'immutable-id',
        Config: { Labels: { 'com.docker.compose.project': 'expected', 'com.docker.compose.service': 'vector' } },
      };
    });
    await docker.control('restart');
    assert.deepEqual(calls[1], ['POST', '/containers/immutable-id/restart?t=20']);
    await assert.rejects(() => docker.control('exec'), /Invalid operation/);
    assert.equal(calls.length, 2);
  });
});
