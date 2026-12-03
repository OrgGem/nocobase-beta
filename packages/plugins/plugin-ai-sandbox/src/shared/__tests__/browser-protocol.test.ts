/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import {
  sanitizeClientSearchConfig,
  validateActRequest,
  validateBrowserSnapshot,
  validateHttpsUrl,
  validateOpenRequest,
  validateSearchRequest,
} from '../browser-protocol';

describe('browser sandbox protocol validation', () => {
  it('validates search queries, sources, limits and timeouts', () => {
    expect(validateSearchRequest({ query: "  Cap'n Web  " })).toEqual({
      query: "Cap'n Web",
      engine: 'auto',
      limit: 8,
      timeoutMs: 15_000,
    });
    expect(() => validateSearchRequest({ query: '' })).toThrow();
    expect(() => validateSearchRequest({ query: 'x'.repeat(501) })).toThrow();
    expect(() => validateSearchRequest({ query: 'ok', engine: 'bing' })).toThrow();
    expect(() => validateSearchRequest({ query: 'ok', limit: 0 })).toThrow();
    expect(() => validateSearchRequest({ query: 'ok', limit: 16 })).toThrow();
    expect(() => validateSearchRequest({ query: 'ok', timeoutMs: 100 })).toThrow();
  });

  it('accepts only public HTTPS URLs without embedded credentials', () => {
    expect(validateHttpsUrl('https://en.wikipedia.org/wiki/Cap%27n_Proto')).toBe(
      'https://en.wikipedia.org/wiki/Cap%27n_Proto',
    );
    for (const bad of [
      'http://en.wikipedia.org/wiki/Insecure',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://user:secret@example.com/path',
      '',
    ]) {
      expect(() => validateHttpsUrl(bad)).toThrow();
    }
  });

  it('validates open and act tool arguments', () => {
    expect(validateOpenRequest({ ref: 'e3' })).toEqual({ ref: 'e3', url: undefined, timeoutMs: 15_000 });
    expect(validateOpenRequest({ url: 'https://github.com/cloudflare/capnweb' })).toMatchObject({
      url: 'https://github.com/cloudflare/capnweb',
    });
    expect(() => validateOpenRequest({})).toThrow();
    expect(() => validateOpenRequest({ ref: '../bad' })).toThrow();

    expect(validateActRequest({ action: 'click', ref: 'e2' })).toMatchObject({ action: 'click', ref: 'e2' });
    expect(() => validateActRequest({ action: 'click' })).toThrow();
    expect(() => validateActRequest({ action: 'filter' })).toThrow();
    expect(validateActRequest({ action: 'scroll' })).toMatchObject({ action: 'scroll', direction: 'down' });
  });

  it('sanitizes client search config and guest snapshots across trust boundaries', () => {
    expect(
      sanitizeClientSearchConfig({
        googleApiKey: ' key-1 ',
        googleCx: ' cx-1 ',
        customSearchUrl: 'https://searx.example.com/search',
      }),
    ).toEqual({
      googleApiKey: 'key-1',
      googleCx: 'cx-1',
      customSearchUrl: 'https://searx.example.com/search',
    });
    expect(() => sanitizeClientSearchConfig({ customSearchUrl: 'http://127.0.0.1:8080/search' })).toThrow();

    const snap = validateBrowserSnapshot({
      ok: true,
      view: 'serp',
      url: 'sandbox://search?q=test',
      title: 'Search: test',
      source: 'auto',
      summary: 'Summary',
      results: [{ ref: 'bad-ref', title: 'Hit', url: 'https://example.com', snippet: 'Text', source: 'Wiki' }],
      elements: [{ ref: 'e1', tag: 'script', label: 'Hit', href: 'https://example.com' }],
      pinnedSnippets: ['important snippet', ''],
    });
    expect(snap.results[0].ref).toBe('e1');
    expect(snap.elements[0].tag).toBe('section');
    expect(snap.pinnedSnippets).toEqual(['important snippet']);
  });
});
