// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RCLONE_SNIPPETS } from '../../shared/constants';
import { RcloneExplorer } from '../components/RcloneExplorer';
import { RcloneSettings } from '../components/RcloneSettings';
import { PluginRcloneManagerClientV2 } from '../plugin';

const mocks = vi.hoisted(() => ({
  api: {
    getRuntimeOptions: vi.fn(),
    getRawConfig: vi.fn(),
    setRuntimeOptions: vi.fn(),
    saveRawConfig: vi.fn(),
    listRemotes: vi.fn(),
    listDisks: vi.fn(),
    listFiles: vi.fn(),
    renameItem: vi.fn(),
    mkdir: vi.fn(),
    triggerTransferWorkflow: vi.fn(),
  },
  session: { current: {} as Record<string, unknown> },
  translate: vi.fn((message: string) => message),
}));

vi.mock('../api', () => ({ useRcloneApi: () => mocks.api }));
vi.mock('../hooks/useRcloneSession', () => ({ useRcloneSession: () => mocks.session.current }));
vi.mock('../locale', () => ({ useT: () => mocks.translate }));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function defer<T>(): Deferred<T> {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

const connections = [
  { id: 1, name: 'connection-a', enabled: true },
  { id: 2, name: 'connection-b', enabled: true },
];

function setSession(selectedConnectionId = 1, canRawConfig = true): void {
  mocks.session.current = {
    connections,
    enabledConnections: connections,
    selectedConnectionId,
    setSelectedConnectionId: vi.fn(),
    refreshSession: vi.fn(async () => undefined),
    permissions: {
      canAccess: true,
      canRead: true,
      canTransfer: true,
      canManageRemotes: true,
      canLocalFs: false,
      canMounts: false,
      canServes: false,
      canRawConfig,
      canManageConnections: false,
      canManage: false,
    },
  };
}

async function openFileTransferDialog() {
  render(<RcloneExplorer />);
  await waitFor(() => expect(mocks.api.listFiles).toHaveBeenCalled(), { timeout: 2_000 });
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(await screen.findByRole('button', { name: /Copy Left -> Right/ }, { timeout: 2_000 }));
  return screen.findByRole('dialog', { name: 'Dispatch Rclone Workflow Transfer' }, { timeout: 2_000 });
}

beforeEach(() => {
  vi.clearAllMocks();
  setSession();
  mocks.api.getRuntimeOptions.mockResolvedValue({
    options: { transfers: 4 },
    paths: { config: '/daemon/rclone.conf' },
  });
  mocks.api.getRawConfig.mockResolvedValue({ path: '/daemon/rclone.conf', configDisabled: false, content: '' });
  mocks.api.setRuntimeOptions.mockResolvedValue(undefined);
  mocks.api.saveRawConfig.mockResolvedValue(undefined);
  mocks.api.listRemotes.mockResolvedValue([{ name: 'cloud', type: 's3', isLocal: false }]);
  mocks.api.listDisks.mockResolvedValue([]);
  mocks.api.listFiles.mockResolvedValue([{ Name: ' report.txt ', IsDir: false, Size: 1 }]);
  mocks.api.renameItem.mockResolvedValue({ ok: true });
  mocks.api.mkdir.mockResolvedValue({ ok: true });
  mocks.api.triggerTransferWorkflow.mockResolvedValue({ id: 77 });
});

afterEach(() => cleanup());

describe('Rclone Manager client functional regressions', () => {
  it('discards a slow connection A settings response after connection B fails to load', async () => {
    const runtimeA = defer<{ options: Record<string, unknown>; paths: { config: string } }>();
    const rawA = defer<{ path: string; configDisabled: boolean; content: string }>();
    mocks.api.getRuntimeOptions.mockImplementation((connectionId: number) =>
      connectionId === 1 ? runtimeA.promise : Promise.reject(new Error('connection B unavailable')),
    );
    mocks.api.getRawConfig.mockImplementation((connectionId: number) =>
      connectionId === 1
        ? rawA.promise
        : Promise.resolve({ path: '/b/rclone.conf', configDisabled: false, content: '[B]' }),
    );

    const view = render(<RcloneSettings />);
    await waitFor(() => expect(mocks.api.getRuntimeOptions).toHaveBeenCalledWith(1));
    setSession(2);
    view.rerender(<RcloneSettings />);
    await waitFor(() => expect(mocks.api.getRuntimeOptions).toHaveBeenCalledWith(2));

    await act(async () => {
      runtimeA.resolve({ options: { transfers: 99 }, paths: { config: '/a/rclone.conf' } });
      rawA.resolve({ path: '/a/rclone.conf', configDisabled: false, content: '[stale A config]' });
      await Promise.resolve();
    });

    expect(screen.getByLabelText('Raw rclone.conf editor')).toHaveValue('');
    expect(screen.getByRole('button', { name: /Apply Runtime Flags/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Overwrite rclone\.conf/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Overwrite rclone\.conf/ }));
    expect(mocks.api.saveRawConfig).not.toHaveBeenCalled();
    expect(mocks.api.setRuntimeOptions).not.toHaveBeenCalled();
  });

  it('ignores a slow A source response after switching to B when B source loading fails', async () => {
    const remotesA = defer<Array<{ name: string; type: string; isLocal: boolean }>>();
    mocks.api.listRemotes.mockImplementation((connectionId: number) =>
      connectionId === 1 ? remotesA.promise : Promise.reject(new Error('connection B unavailable')),
    );

    const view = render(<RcloneExplorer />);
    await waitFor(() => expect(mocks.api.listRemotes).toHaveBeenCalledWith(1));
    setSession(2);
    view.rerender(<RcloneExplorer />);
    await waitFor(() => expect(mocks.api.listRemotes).toHaveBeenCalledWith(2));

    await act(async () => {
      remotesA.resolve([{ name: 'stale-a', type: 's3', isLocal: false }]);
      await Promise.resolve();
    });

    expect(mocks.api.listFiles).not.toHaveBeenCalledWith(1, expect.anything(), expect.anything());
  });

  it('preserves leading and trailing filename spaces through the Explorer rename action', async () => {
    render(<RcloneExplorer />);
    await waitFor(() => expect(mocks.api.listFiles).toHaveBeenCalled(), { timeout: 2_000 });
    const renameButtons = await screen.findAllByRole('button', { name: /Rename/ }, { timeout: 2_000 });
    fireEvent.click(renameButtons[0]);

    const dialog = await screen.findByRole('dialog', { name: 'Rename Item' });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' renamed report.txt ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(mocks.api.renameItem).toHaveBeenCalled());
    expect(mocks.api.renameItem).toHaveBeenCalledWith(1, 'cloud:', ' report.txt ', ' renamed report.txt ', false);
  });

  it.each([' ', '.', '..', 'folder/name', 'folder\\name'])(
    'does not send invalid rename target %j to the client API',
    async (invalidName) => {
      render(<RcloneExplorer />);
      await waitFor(() => expect(mocks.api.listFiles).toHaveBeenCalled(), { timeout: 2_000 });
      const renameButtons = await screen.findAllByRole('button', { name: /Rename/ }, { timeout: 2_000 });
      fireEvent.click(renameButtons[0]);

      const dialog = await screen.findByRole('dialog', { name: 'Rename Item' });
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: invalidName } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
      await act(async () => Promise.resolve());

      expect(mocks.api.renameItem).not.toHaveBeenCalled();
    },
  );

  it('preserves leading and trailing whitespace when creating an Explorer folder', async () => {
    render(<RcloneExplorer />);
    await waitFor(() => expect(mocks.api.listFiles).toHaveBeenCalled(), { timeout: 2_000 });
    fireEvent.click(screen.getAllByRole('button', { name: /New Folder/ })[0]);

    const dialog = await screen.findByRole('dialog', { name: 'Create Folder' });
    fireEvent.change(within(dialog).getByPlaceholderText('Folder name'), {
      target: { value: '  new folder  ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(mocks.api.mkdir).toHaveBeenCalledWith(1, 'cloud:', '  new folder  '));
  });

  it('keeps whitespace-only new folder input from reaching the client API', async () => {
    render(<RcloneExplorer />);
    await waitFor(() => expect(mocks.api.listFiles).toHaveBeenCalled(), { timeout: 2_000 });
    fireEvent.click(screen.getAllByRole('button', { name: /New Folder/ })[0]);

    const dialog = await screen.findByRole('dialog', { name: 'Create Folder' });
    fireEvent.change(within(dialog).getByPlaceholderText('Folder name'), { target: { value: '  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    await act(async () => Promise.resolve());

    expect(mocks.api.mkdir).not.toHaveBeenCalled();
  });

  it('blocks single-file transfers into an unrooted bucket when the destination omits the bucket name', async () => {
    mocks.api.listRemotes.mockResolvedValue([{ name: 'bucket', type: 's3', isLocal: false, bucketBased: true }]);
    const dialog = await openFileTransferDialog();

    expect(within(dialog).getByText(/Bucket-based storage requires a bucket folder/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    await act(async () => Promise.resolve());

    expect(mocks.api.triggerTransferWorkflow).not.toHaveBeenCalled();
  });

  it('allows a bucket path with a whitespace-only filename segment', async () => {
    mocks.api.listRemotes.mockResolvedValue([{ name: 'bucket', type: 's3', isLocal: false, bucketBased: true }]);
    const dialog = await openFileTransferDialog();
    fireEvent.change(within(dialog).getByLabelText('Destination Sub-path'), { target: { value: 'my-bucket/ ' } });

    await waitFor(() => expect(within(dialog).queryByText(/Bucket-based storage requires a bucket folder/)).toBeNull());
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));

    await waitFor(() =>
      expect(mocks.api.triggerTransferWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'operations/copyfile', dstFs: 'bucket:', dstRemote: 'my-bucket/ ' }),
      ),
    );
  });

  it('registers a raw-config-only settings route separate from connection management', async () => {
    const tabs: Array<Record<string, unknown>> = [];
    const menus: Array<Record<string, unknown>> = [];
    const plugin = Object.create(PluginRcloneManagerClientV2.prototype) as PluginRcloneManagerClientV2;
    Object.defineProperties(plugin, {
      app: { value: { addProvider: vi.fn(), pm: { get: vi.fn(() => undefined) } } },
      pluginSettingsManager: {
        value: {
          addMenuItem: vi.fn((item: Record<string, unknown>) => menus.push(item)),
          addPageTabItem: vi.fn((item: Record<string, unknown>) => tabs.push(item)),
        },
      },
      t: { value: (message: string) => message },
    });

    await plugin.load();

    expect(menus).toContainEqual(
      expect.objectContaining({ key: 'rclone-manager', aclSnippet: RCLONE_SNIPPETS.access }),
    );
    expect(tabs).toContainEqual(
      expect.objectContaining({ key: 'raw-settings', aclSnippet: RCLONE_SNIPPETS.rawConfig }),
    );
    expect(tabs).toContainEqual(expect.objectContaining({ key: 'settings', aclSnippet: RCLONE_SNIPPETS.connections }));
  });
});
