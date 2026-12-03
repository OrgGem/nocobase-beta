/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { PdfJsViewer } from '../components/PdfJsViewer';

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({
    apiClient: {
      auth: { token: 'test-token', role: 'admin' },
      getHeaders: () => ({ Authorization: 'Bearer test-token', 'X-Role': 'admin' }),
      axios: { defaults: { baseURL: '/api' } },
    },
  }),
}));

vi.mock('../locale', () => ({
  useT: () => (key: string, params?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? '')),
}));

describe('PdfJsViewer toolbar zoom, rotate, and accessibility', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob([pngBytes], { type: 'image/png' }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('supports zoom in/out, rotate left/right, reset view, aria-disabled bounds, and roving arrow keys', async () => {
    render(<PdfJsViewer attachmentId={30} filename="invoice.png" mimetype="image/png" />);

    const toolbar = screen.getByRole('toolbar', { name: 'Preview controls' });
    expect(toolbar).toBeTruthy();

    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' });
    const resetBtn = screen.getByRole('button', { name: 'Reset view' });
    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' });
    const rotateLeftBtn = screen.getByRole('button', { name: 'Rotate left' });
    const rotateRightBtn = screen.getByRole('button', { name: 'Rotate right' });

    expect(resetBtn.textContent).toBe('100%');

    // Roving tabindex arrow key navigation
    zoomOutBtn.focus();
    fireEvent.keyDown(toolbar, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(resetBtn);
    fireEvent.keyDown(toolbar, { key: 'End' });
    expect(document.activeElement).toBe(rotateRightBtn);

    // Zoom in & rotate right
    fireEvent.click(zoomInBtn);
    expect(resetBtn.textContent).toBe('125%');
    expect(screen.getByRole('status').textContent).toBe('Zoom 125%');

    fireEvent.click(rotateRightBtn);
    expect(screen.getByText('90°')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Rotated 90°');

    fireEvent.click(rotateLeftBtn);
    expect(screen.queryByText('90°')).toBeNull();

    // Zoom out to minimum (50%) sets aria-disabled="true" without native disabled
    fireEvent.click(zoomOutBtn); // 100%
    fireEvent.click(zoomOutBtn); // 75%
    fireEvent.click(zoomOutBtn); // 50%
    expect(resetBtn.textContent).toBe('50%');
    expect(zoomOutBtn.getAttribute('aria-disabled')).toBe('true');
    expect(zoomOutBtn.hasAttribute('disabled')).toBe(false);

    // Clicking while aria-disabled is ignored
    fireEvent.click(zoomOutBtn);
    expect(resetBtn.textContent).toBe('50%');

    // Reset view restores 100% and 0°
    fireEvent.click(rotateRightBtn);
    fireEvent.click(resetBtn);
    expect(resetBtn.textContent).toBe('100%');
    expect(screen.queryByText('90°')).toBeNull();
  });
});
