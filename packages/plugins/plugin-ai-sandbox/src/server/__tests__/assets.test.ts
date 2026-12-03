/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import type { Context } from '@nocobase/actions';
import Koa from 'koa';
import request from 'supertest';
import { serveAsset, sandboxCsp, frameDocument, browserSandboxCsp, browserFrameDocument } from '../assets';

function context(name: unknown, method = 'GET') {
  const headers: Record<string, string> = {};
  const ctx = {
    method,
    origin: 'https://nocobase.example',
    protocol: 'https',
    host: 'nocobase.example',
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
  it.each([undefined, 'null', 'https://untrusted.example'])(
    'serves the frame from the request URL when Origin is %s',
    async (origin) => {
      const app = new Koa({ proxy: true });
      app.use(async (ctx, next) => {
        const actionContext = Object.assign(ctx, {
          action: { params: { name: ctx.query.name } },
        }) as unknown as Context;
        await serveAsset(actionContext, next);
      });
      const response = request(app.callback())
        .get('/portal/api/aiSandbox:asset?name=frame.html')
        .set('Host', 'internal-app:13000')
        .set('X-Forwarded-Host', 'nocobase.example')
        .set('X-Forwarded-Proto', 'https');
      if (origin !== undefined) response.set('Origin', origin);
      const result = await response.expect(200).expect('Content-Type', /text\/html/);
      expect(result.text).toContain('src="https://nocobase.example/portal/api/aiSandbox:asset?name=frame.js"');
      expect(result.headers['content-security-policy']).toContain(
        'connect-src https://nocobase.example/portal/api/aiSandbox:asset;',
      );
      expect(result.headers['access-control-allow-origin']).toBe('*');
      expect(result.headers['access-control-allow-credentials']).toBeUndefined();
    },
  );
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
  it('serves the browser sandbox frame with opaque origin, locked script-src and HTTPS-only client CORS', async () => {
    const { ctx, headers } = context('frame-browser.html');
    await serveAsset(ctx, async () => {});
    expect(headers['Content-Security-Policy']).toContain('sandbox allow-scripts;');
    expect(headers['Content-Security-Policy']).not.toContain('allow-same-origin');
    expect(headers['Content-Security-Policy']).toContain('script-src https://nocobase.example/api/aiSandbox:asset;');
    expect(headers['Content-Security-Policy']).toContain(
      'connect-src https://nocobase.example/api/aiSandbox:asset https:;',
    );
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'self'");
    expect(headers['Access-Control-Allow-Credentials']).toBeUndefined();
    expect(browserSandboxCsp('https://nocobase.example/api/aiSandbox:asset?name=frame-browser.html')).not.toContain(
      'unsafe-eval',
    );
    expect(browserFrameDocument('https://nocobase.example/api/aiSandbox:asset')).toContain(
      'type="module" crossorigin="anonymous"',
    );
  });
  it('streams embedded MicroPython WASM and CapnWeb assets directly from local plugin runtime without CDN links', async () => {
    const manifestPath = path.resolve(__dirname, '../../../runtime/manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      bundled: boolean;
      cdn: boolean;
      hashes: Record<string, string>;
    };
    expect(manifest.bundled).toBe(true);
    expect(manifest.cdn).toBe(false);
    expect(JSON.stringify(manifest)).not.toContain('http');

    const app = new Koa();
    app.use(async (ctx, next) => {
      const actionContext = Object.assign(ctx, {
        action: { params: { name: ctx.query.name } },
      }) as unknown as Context;
      await serveAsset(actionContext, next);
    });

    const wasmRes = await request(app.callback())
      .get('/api/aiSandbox:asset?name=micropython.wasm')
      .set('Origin', 'null')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200)
      .expect('Content-Type', /application\/wasm/);

    const wasmBytes = wasmRes.body as Buffer;
    expect(wasmBytes.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d]))).toBe(true);
    expect(createHash('sha256').update(wasmBytes).digest('hex')).toBe(manifest.hashes['micropython.wasm']);

    for (const jsAsset of ['micropython.mjs', 'capnweb.mjs'] as const) {
      const jsRes = await request(app.callback())
        .get(`/api/aiSandbox:asset?name=${jsAsset}`)
        .set('Origin', 'null')
        .expect(200)
        .expect('Content-Type', /text\/javascript/);
      expect(createHash('sha256').update(jsRes.text, 'utf8').digest('hex')).toBe(manifest.hashes[jsAsset]);
    }
  });
  it('honors CF-Visitor HTTPS scheme behind Cloudflare Tunnel when Koa proxy sees HTTP', async () => {
    const app = new Koa({ proxy: false });
    app.use(async (ctx, next) => {
      const actionContext = Object.assign(ctx, {
        action: { params: { name: ctx.query.name } },
      }) as unknown as Context;
      await serveAsset(actionContext, next);
    });
    const res = await request(app.callback())
      .get('/api/aiSandbox:asset?name=frame-browser.html')
      .set('Host', 'portal.gems.id.vn')
      .set('CF-Visitor', '{"scheme":"https"}')
      .expect(200);
    expect(res.headers['content-security-policy']).toContain(
      'script-src https://portal.gems.id.vn/api/aiSandbox:asset;',
    );
    expect(res.text).toContain('src="https://portal.gems.id.vn/api/aiSandbox:asset?name=frame-browser.js"');
  });
});
