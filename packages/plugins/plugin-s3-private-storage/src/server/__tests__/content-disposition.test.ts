/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

﻿import { buildContentDisposition, resolveSafeStreamDispositionMode } from '../content-disposition';

describe('buildContentDisposition', () => {
  it('produces attachment with ASCII fallback and UTF-8 filename*', () => {
    const value = buildContentDisposition('báo cáo tháng.txt', 'attachment');
    expect(value).toMatch(/^attachment; /);
    expect(value).toMatch(/filename="[^"]*"/);
    expect(value).toContain("filename*=UTF-8''");
    expect(value).toContain(encodeURIComponent('báo cáo tháng.txt'));
    // ASCII fallback strips non-ASCII chars
    const fallback = value.match(/filename="([^"]*)"/)?.[1] || '';
    expect(fallback).toMatch(/^[\x20-\x7E]+$/);
  });

  it('produces inline disposition for preview mode', () => {
    const value = buildContentDisposition('report.pdf', 'inline');
    expect(value).toMatch(/^inline; /);
  });

  it('percent-encodes RFC 5987 special characters', () => {
    const value = buildContentDisposition("a'b(c).txt", 'attachment');
    // ' ( ) must be percent-encoded in filename*
    expect(value).toContain('a%27b%28c%29.txt');
  });

  it('replaces quotes and backslashes in the ASCII fallback', () => {
    const value = buildContentDisposition('we"ird\\name.txt', 'attachment');
    const fallback = value.match(/filename="([^"]*)"/)?.[1] || '';
    expect(fallback).not.toContain('"');
    expect(fallback).not.toContain('\\');
  });

  it('replaces quotes with underscores so the fallback stays printable', () => {
    const value = buildContentDisposition('"""', 'attachment');
    expect(value).toContain('filename="___"');
  });

  it('falls back to "file" when the name is empty', () => {
    const value = buildContentDisposition('', 'attachment');
    expect(value).toContain('filename="file"');
  });

  it('forces attachment disposition for active scriptable content even when mode is inline', () => {
    expect(resolveSafeStreamDispositionMode('inline', 'xss.html', 'text/html')).toBe('attachment');
    expect(resolveSafeStreamDispositionMode('inline', 'vector.svg', 'image/svg+xml')).toBe('attachment');
    expect(resolveSafeStreamDispositionMode('inline', 'feed.xml', 'application/xml')).toBe('attachment');
    expect(resolveSafeStreamDispositionMode('inline', 'report.pdf', 'application/pdf')).toBe('inline');
    expect(resolveSafeStreamDispositionMode('inline', 'photo.png', 'image/png')).toBe('inline');
    expect(resolveSafeStreamDispositionMode('attachment', 'photo.png', 'image/png')).toBe('attachment');
  });
});
