// SPDX-License-Identifier: Apache-2.0

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HaproxyRawConfigResponse } from '../../shared/types';
import { HaproxyRawConfigView } from '../components/HaproxyRawConfigView';

const api = vi.hoisted(() => ({
  myPermissions: async () => ({ canAccess: true, canRawConfig: true }),
  listConnections: async () => [
    { id: 1, name: 'A', enabled: true },
    { id: 2, name: 'B', enabled: true },
  ],
  getRawConfig: vi.fn<[number], Promise<HaproxyRawConfigResponse>>(),
  pushRawConfig: vi.fn(),
  pushRawConfigBatch: vi.fn(),
}));
vi.mock('../api', () => ({ useHaproxyApi: () => api }));
vi.mock('../locale', () => ({ useT: () => (s: string) => s }));

const configA = { content: '# node A', version: 11, checksum: 'hash-A' };
const configB = { content: '# node B', version: 11, checksum: 'hash-B' };

describe('Raw configuration belongs to the selected node', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });
  it('clears node A and blocks both push actions if loading node B fails', async () => {
    api.getRawConfig.mockResolvedValueOnce(configA).mockRejectedValueOnce(new Error('Node B offline'));
    const view = render(<HaproxyRawConfigView fixedConnectionId={1} />);
    await screen.findByDisplayValue(configA.content);
    view.rerender(<HaproxyRawConfigView fixedConnectionId={2} />);
    await screen.findByText('Node B offline');
    expect(screen.queryByDisplayValue(configA.content)).toBeNull();
    expect(screen.queryByText('hash-A')).toBeNull();
    for (const label of ['Push to Current Node', 'Push / Sync to Multiple Nodes']) {
      const button = screen.getByText(label).closest('button');
      expect(button?.disabled).toBe(true);
      if (button) fireEvent.click(button);
    }
    expect(api.pushRawConfig).not.toHaveBeenCalled();
    expect(api.pushRawConfigBatch).not.toHaveBeenCalled();
  });

  it('ignores a slow response from node A after node B is loaded', async () => {
    let finish: (value: HaproxyRawConfigResponse) => void;
    const delayed = new Promise<HaproxyRawConfigResponse>((resolve) => {
      finish = resolve;
    });
    api.getRawConfig.mockReturnValueOnce(delayed).mockResolvedValue(configB);
    const view = render(<HaproxyRawConfigView fixedConnectionId={1} />);
    await waitFor(() => expect(api.getRawConfig).toHaveBeenCalledWith(1));
    view.rerender(<HaproxyRawConfigView fixedConnectionId={2} />);
    await screen.findByDisplayValue(configB.content);
    await act(async () => {
      finish(configA);
      await delayed;
    });
    await waitFor(() => expect(screen.queryByDisplayValue(configA.content)).toBeNull());
    fireEvent.click(screen.getByText('Push to Current Node'));
    await waitFor(() =>
      expect(api.pushRawConfig).toHaveBeenCalledWith(2, configB.content, expect.objectContaining({ version: 11 })),
    );
  });
});
