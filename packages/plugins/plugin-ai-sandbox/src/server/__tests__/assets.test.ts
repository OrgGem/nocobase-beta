/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import type { Context } from '@nocobase/actions';
import { serveAsset, sandboxCsp, frameDocument } from '../assets';

function context(name: unknown, method = 'GET') {
  const headers: Record<string, string> = {};
  const ctx = {
    method,
    origin: 'https://nocobase.example',
    originalUrl: '/api/aiSandbox:asset?name=frame.html',
    action: { params: { name } },
    set: (key: string, value: string) => {
      headers[key] = value;
    },
    throw: (status: number) => {
      throw new Error(String(status));
    },
  } as unknown as Context;
  return { ctx, headers };
}

describe('public sandbox asset boundary', () => {
  it('rejects traversal, inherited object keys and write requests', async () => {
    for (const name of ['../../package.json', '__proto__', 'toString', ['frame.js'], undefined]) {
      await expect(serveAsset(context(name).ctx, async () => {})).rejects.toThrow('404');
    }
    await expect(serveAsset(context('frame.js', 'POST').ctx, async () => {})).rejects.toThrow('405');
  });
  it('serves an opaque frame with a narrow asset-only CSP and no credentials', async () => {
    const { ctx, headers } = context('frame.html');
    await serveAsset(ctx, async () => {});
    expect(headers['Content-Security-Policy']).toContain('sandbox allow-scripts;');
    expect(headers['Content-Security-Policy']).not.toContain('allow-same-origin');
    expect(headers['Access-Control-Allow-Origin']).toBe('*');
    expect(headers['Access-Control-Allow-Credentials']).toBeUndefined();
    expect(sandboxCsp('https://nocobase.example/api/aiSandbox:asset?name=frame.html')).toContain(
      'connect-src https://nocobase.example/api/aiSandbox:asset;',
    );
    expect(frameDocument('https://nocobase.example/api/aiSandbox:asset')).toContain('crossorigin="anonymous"');
  });
});
