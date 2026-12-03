/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { createReadStream } from 'fs';
import path from 'path';
import { Readable } from 'stream';

const types: Record<string, string> = {
  'frame.js': 'text/javascript',
  'frame-browser.js': 'text/javascript',
  'capnweb.mjs': 'text/javascript',
  'worker.js': 'text/javascript',
  'micropython.mjs': 'text/javascript',
  'micropython.wasm': 'application/wasm',
};

function escapeAttr(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function frameDocument(endpoint: string) {
  const url = new URL(endpoint);
  url.searchParams.set('name', 'frame.js');
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script crossorigin="anonymous" src="${escapeAttr(
    url.href,
  )}"></script></body></html>`;
}

export function browserFrameDocument(endpoint: string) {
  const url = new URL(endpoint);
  url.searchParams.set('name', 'frame-browser.js');
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" crossorigin="anonymous" src="${escapeAttr(
    url.href,
  )}"></script></body></html>`;
}

export function sandboxCsp(endpoint: string) {
  const url = new URL(endpoint);
  // CSP source matching ignores query strings. The endpoint only serves these fixed, public runtime files.
  const source = url.origin + url.pathname;
  return `sandbox allow-scripts; default-src 'none'; script-src ${source} blob: 'wasm-unsafe-eval'; connect-src ${source}; worker-src blob:; base-uri 'none'; form-action 'none'; object-src 'none'`;
}

export function browserSandboxCsp(endpoint: string) {
  const url = new URL(endpoint);
  // Opaque-origin frame (no allow-same-origin): scripts come strictly from the fixed runtime endpoint, while direct client CORS queries are restricted to HTTPS.
  const source = url.origin + url.pathname;
  return `sandbox allow-scripts; default-src 'none'; script-src ${source}; style-src 'unsafe-inline'; img-src data: https:; connect-src ${source} https:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'self'`;
}

export function resolveRequestProtocol(ctx: Context): 'http' | 'https' {
  if (ctx.protocol === 'https') return 'https';
  const getHeader = typeof ctx.get === 'function' ? (key: string) => ctx.get(key) : () => '';
  const forwardedProto = getHeader('x-forwarded-proto').split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return 'https';
  const cfVisitor = getHeader('cf-visitor');
  if (cfVisitor) {
    try {
      const parsed = JSON.parse(cfVisitor) as { scheme?: unknown };
      if (parsed.scheme === 'https') return 'https';
    } catch {
      // Ignore malformed CF-Visitor header.
    }
  }
  return 'http';
}

export async function serveAsset(ctx: Context, next: () => Promise<void>) {
  if (ctx.method !== 'GET') ctx.throw(405);
  const name = ctx.action.params.name;
  ctx.set('X-Content-Type-Options', 'nosniff');
  ctx.set('Access-Control-Allow-Origin', '*');
  ctx.set('Vary', 'Origin');
  ctx.set('Cross-Origin-Resource-Policy', 'cross-origin');
  ctx.set('Referrer-Policy', 'no-referrer');
  ctx.set('Cache-Control', 'public, max-age=3600');
  const protocol = resolveRequestProtocol(ctx);
  const endpoint = new URL(ctx.originalUrl, `${protocol}://${ctx.host}`).href;
  if (name === 'frame.html') {
    ctx.set('Content-Security-Policy', sandboxCsp(endpoint));
    ctx.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    ctx.type = 'text/html';
    ctx.body = Readable.from([frameDocument(endpoint)]);
  } else if (name === 'frame-browser.html') {
    ctx.set('Content-Security-Policy', browserSandboxCsp(endpoint));
    ctx.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    ctx.type = 'text/html';
    ctx.body = Readable.from([browserFrameDocument(endpoint)]);
  } else if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(types, name)) {
    ctx.type = types[name];
    ctx.body = createReadStream(path.resolve(__dirname, '../../runtime', name));
  } else {
    ctx.throw(404);
  }
  await next();
}
