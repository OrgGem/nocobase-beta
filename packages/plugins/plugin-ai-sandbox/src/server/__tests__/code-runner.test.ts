// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunner } from '../../../runner/server.mjs';
import { executeCodeRemote, type CodeCall } from '../code-runner';

const token = 'code-mode-test-token-only-1234567890';
let runner: ReturnType<typeof createRunner>;
async function listen(
  executeCode: (
    request: unknown,
    options: { invoke(call: Record<string, unknown>): Promise<unknown>; signal: AbortSignal },
  ) => Promise<unknown>,
) {
  runner = createRunner({ token, image: 'unused', executeCode });
  await new Promise<void>((resolve) => runner.server.listen(0, '127.0.0.1', resolve));
  const address = runner.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing runner address');
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => {
  runner?.abortAll();
  if (runner) await new Promise<void>((resolve) => runner.server.close(() => resolve()));
});
const request = { code: 'return 1', toolNames: ['dataQuery'], timeoutMs: 1000 };

describe('Code Mode authenticated RPC transport', () => {
  it('returns parallel tool results through one connection without forwarding credentials to the guest', async () => {
    const url = await listen(async (job, { invoke }) => {
      expect(JSON.stringify(job)).not.toContain(token);
      const replies = await Promise.all(
        [1, 2].map((id) => invoke({ type: 'call', id: `c${id}`, name: 'dataQuery', args: { id } })),
      );
      return { type: 'complete', result: replies, logs: [] };
    });
    const invoke = vi.fn(async (call: CodeCall) => ({ value: call.args }));
    const result = await executeCodeRemote(request, invoke, { url, token });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.result).toEqual([
      { type: 'reply', id: 'c1', ok: true, value: { value: { id: 1 } } },
      { type: 'reply', id: 'c2', ok: true, value: { value: { id: 2 } } },
    ]);
  });
  it('rejects unauthorized handshakes before execution', async () => {
    const execute = vi.fn(async () => ({ type: 'complete', result: 1, logs: [] }));
    const url = await listen(execute);
    await expect(executeCodeRemote(request, async () => 1, { url, token: `${token}-wrong` })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });
  it('forwards only allowlisted error codes, never host error messages or stacks', async () => {
    const url = await listen(async (_job, { invoke }) => ({
      type: 'complete',
      logs: [],
      result: await Promise.all(
        [1, 2].map((id) => invoke({ type: 'call', id: String(id), name: 'dataQuery', args: {} })),
      ),
    }));
    const output = await executeCodeRemote(
      request,
      async (call) => {
        throw Object.assign(new Error('SECRET SQL connection'), {
          code: call.id === '1' ? 'CODE_MODE_PERMISSION_DENIED' : 'SECRET-custom-code',
        });
      },
      { url, token },
    );
    expect(JSON.stringify(output)).not.toContain('SECRET');
    expect(output.result).toMatchObject([
      { code: 'CODE_MODE_PERMISSION_DENIED' },
      { code: 'CODE_MODE_EXECUTION_FAILED' },
    ]);
  });
  it('preserves a safe runtime failure code without exposing guest exception text', async () => {
    const url = await listen(async () => {
      throw Object.assign(new Error('SECRET guest data'), { code: 'CODE_MODE_MISSING_RETURN' });
    });
    await expect(executeCodeRemote(request, async () => 1, { url, token })).rejects.toMatchObject({
      code: 'CODE_MODE_MISSING_RETURN',
      message: 'Code Mode execution failed.',
    });
  });
  it('does not execute duplicate guest IDs twice', async () => {
    const url = await listen(async (_job, { invoke }) => {
      const call = { type: 'call', id: 'same', name: 'dataQuery', args: {} };
      await invoke(call);
      await invoke(call);
      return { type: 'complete', result: 1, logs: [] };
    });
    const handler = vi.fn(async () => 1);
    await expect(executeCodeRemote(request, handler, { url, token })).rejects.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
  });
  it('cancels the broker on caller abort and rejects oversized results', async () => {
    const url = await listen(async () => ({ type: 'complete', result: 'x'.repeat(17000), logs: [] }));
    await expect(executeCodeRemote(request, async () => 1, { url, token })).rejects.toThrow('output limit');
    const controller = new AbortController();
    controller.abort();
    await expect(executeCodeRemote(request, async () => 1, { url, token }, controller.signal)).rejects.toThrow();
  });
});
