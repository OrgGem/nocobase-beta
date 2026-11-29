/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type RequestListener } from 'http';
import { executeRemote } from '../runner-client';

let server: Server;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
async function listen(handler: RequestListener) {
  server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No HTTP address');
  return `http://127.0.0.1:${address.port}`;
}
const payload = { ok: true, result: 42, stdout: '', stderr: '', files: [] };
describe('workflow runner transport', () => {
  it('fails closed without a configured external runner', async () => {
    await expect(executeRemote('python', { code: 'result=1' }, {})).rejects.toThrow('not configured');
  });
  it('sends normalized input and credentials only to the configured endpoint', async () => {
    let authorization: unknown;
    let body = '';
    const url = await listen((req, res) => {
      authorization = req.headers.authorization;
      expect(req.url).toBe('/v1/run');
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      });
    });
    expect(
      await executeRemote('python', { code: 'result=input', input: { value: 42 } }, { url, token: 'test-only' }),
    ).toEqual(payload);
    expect(authorization).toBe('Bearer test-only');
    expect(JSON.parse(body)).toMatchObject({ language: 'python', input: { value: 42 } });
  });
  it('refuses redirect responses to avoid forwarding credentials', async () => {
    const url = await listen((_req, res) => {
      res.writeHead(302, { Location: 'http://localhost:1' });
      res.end();
    });
    await expect(executeRemote('nodejs', { code: 'result=1' }, { url, token: 'test-only' })).rejects.toThrow();
  });
  it('rejects malformed output and cancels an outstanding request', async () => {
    const url = await listen((req, res) => {
      if (req.headers.authorization === 'Bearer invalid') {
        res.end('{"ok":true}');
        return;
      }
      req.resume();
    });
    await expect(executeRemote('python', { code: 'pass' }, { url, token: 'invalid' })).rejects.toThrow();
    const controller = new AbortController();
    const operation = executeRemote('python', { code: 'pass' }, { url, token: 'test-only' }, controller.signal);
    controller.abort();
    await expect(operation).rejects.toThrow();
  });
});
