import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunner, validateJob } from '../server.mjs';
import { containerArguments } from '../container.mjs';

const token = 'local-test-token-not-a-secret-00000000';
const job = { language: 'python', code: 'result=1', input: null, timeoutMs: 1000 };

test('container policy has resource, filesystem, user and network boundaries without host mounts', () => {
  const args = containerArguments('nb-test', 'local/runtime:1', 1234, 'runsc');
  for (const flag of [
    '--read-only',
    '--network=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65532:65532',
    '--memory=512m',
    '--memory-swap=512m',
    '--pids-limit=64',
    '--cpus=1',
    '--pull=never',
  ])
    assert(args.includes(flag));
  assert(!args.some((arg) => arg.includes('docker.sock') || arg.startsWith('--volume') || arg.startsWith('--mount')));
  assert.throws(() => containerArguments('nb-test', '--privileged', 1234));
});

test('request validation never accepts guest-controlled image, timeout bypass or invalid language', () => {
  assert.deepEqual(validateJob({ ...job, image: 'malicious', privileged: true }), job);
  for (const change of [{ language: 'bash' }, { timeoutMs: 0 }, { timeoutMs: 120001 }, { code: 'x'.repeat(64001) }])
    assert.throws(() => validateJob({ ...job, ...change }));
});

test('runner requires authentication, limits concurrency, and cancels on client disconnect', async () => {
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let aborted;
  const cancelled = new Promise((resolve) => {
    aborted = resolve;
  });
  const { server } = createRunner({
    token,
    image: 'local/runtime:1',
    concurrency: 1,
    execute: async (_request, { signal }) => {
      entered();
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted();
            reject(new Error('cancelled'));
          },
          { once: true },
        ),
      );
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1/run`;
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    const controller = new AbortController();
    const first = fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(job),
      signal: controller.signal,
    }).catch(() => null);
    await started;
    assert.equal(
      (await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(job) }))
        .status,
      429,
    );
    controller.abort();
    await Promise.race([
      cancelled,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('Cancellation not forwarded')), 2000).unref(),
      ),
    ]);
    await first;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
