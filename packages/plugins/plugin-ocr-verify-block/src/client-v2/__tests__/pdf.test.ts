/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { getOverlayPoints, getRotatedDimensions, normalizeRotation } from '../components/pdfGeometry';
import {
  detectPreviewKind,
  fetchAuthenticatedPreview,
  getPdfSource,
  resolvePreviewAuthUrl,
} from '../components/pdfSource';

describe('V2 OCR PDF & Image preview helpers', () => {
  it('scales rectangle coordinates once and expands normalized coordinates to the rendered page size', () => {
    expect(getOverlayPoints({ rect: { x: 10, y: 20, width: 30, height: 40, unit: 'point' } }, 500, 1000, 2)).toBe(
      '20,40 80,40 80,120 20,120',
    );
    expect(
      getOverlayPoints({ rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4, unit: 'normalized' } }, 500, 1000, 2),
    ).toBe('50,200 200,200 200,600 50,600');
  });

  it('rotates normalized and point overlay coordinates across 90, 180, and 270 degrees', () => {
    const item = { rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4, unit: 'normalized' as const } };
    expect(normalizeRotation(-90)).toBe(270);
    expect(getRotatedDimensions(500, 1000, 90)).toEqual({ width: 1000, height: 500 });
    expect(getOverlayPoints(item, 500, 1000, 1, 90)).toBe('800,50 800,200 400,200 400,50');
    expect(getOverlayPoints(item, 500, 1000, 1, 180)).toBe('450,800 300,800 300,400 450,400');
    expect(getOverlayPoints(item, 500, 1000, 1, 270)).toBe('200,450 200,300 600,300 600,450');
  });

  it('preserves point polygons and omits overlays for OCR items without coordinates', () => {
    expect(
      getOverlayPoints(
        {
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.3, y: 0.4 },
          ],
        },
        500,
        1000,
        2,
      ),
    ).toBe('50,200 150,400');
    expect(getOverlayPoints({}, 500, 1000, 2)).toBe('');
  });

  it('sends the current auth headers to local attachments only', () => {
    const headers = { Authorization: 'Bearer test-token', 'X-Role': 'viewer' };
    expect(getPdfSource('/api/filePreviewAuth:download?id=1', 'https://example.test', headers)).toEqual({
      url: 'https://example.test/api/filePreviewAuth:download?id=1',
      httpHeaders: headers,
      withCredentials: true,
    });
    expect(getPdfSource('https://files.example.test/a.pdf', 'https://example.test', headers)).toEqual({
      url: 'https://files.example.test/a.pdf',
      httpHeaders: undefined,
      withCredentials: false,
    });
  });

  it('routes internal attachment URLs through filePreviewAuth:download while keeping external URLs', () => {
    expect(
      resolvePreviewAuthUrl({
        url: '/files/main/main/attachments/30.pdf',
        attachmentId: 30,
      }),
    ).toBe('/api/filePreviewAuth:download?id=30&collection=attachments&mode=inline');
    expect(
      resolvePreviewAuthUrl({
        attachmentId: 42,
        baseURL: 'http://localhost:13000/api/',
      }),
    ).toBe('http://localhost:13000/api/filePreviewAuth:download?id=42&collection=attachments&mode=inline');
    expect(
      resolvePreviewAuthUrl({
        url: 'https://cdn.example.test/invoice.pdf',
        attachmentId: 1,
      }),
    ).toBe('https://cdn.example.test/invoice.pdf');
  });

  it('detects PDF vs image media kinds from magic bytes, MIME types, and filenames', () => {
    expect(detectPreviewKind({ headerBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) })).toBe('image');
    expect(detectPreviewKind({ headerBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]) })).toBe('pdf');
    expect(detectPreviewKind({ mimetype: 'image/jpeg' })).toBe('image');
    expect(detectPreviewKind({ filename: 'scan.webp' })).toBe('image');
    expect(detectPreviewKind({ filename: 'invoice.pdf' })).toBe('pdf');
  });

  it('fetches authenticated preview blobs and rejects unexpected HTML login pages', async () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob([pngHeader], { type: 'image/png' }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const headers = { Authorization: 'Bearer token-123', 'X-Role': 'admin' };
      const loaded = await fetchAuthenticatedPreview({
        url: '/api/filePreviewAuth:download?id=2&collection=attachments&mode=inline',
        origin: 'https://portal.example.test',
        headers,
      });
      expect(loaded.kind).toBe('image');
      expect(loaded.mimeType).toBe('image/png');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://portal.example.test/api/filePreviewAuth:download?id=2&collection=attachments&mode=inline',
        expect.objectContaining({
          method: 'GET',
          headers,
          credentials: 'include',
        }),
      );

      fetchMock.mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        blob: async () => new Blob(['<!doctype html><html></html>'], { type: 'text/html' }),
      });
      await expect(
        fetchAuthenticatedPreview({
          url: '/api/filePreviewAuth:download?id=2&collection=attachments&mode=inline',
          origin: 'https://portal.example.test',
          headers,
        }),
      ).rejects.toThrow('Unexpected HTML response');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
