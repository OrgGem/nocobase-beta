// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginOperations } from '../PluginOperations';

const mockRequest = vi.fn();
const mockApp = {
  apiClient: {
    request: mockRequest,
  },
  i18n: {
    t: (key: string) => key,
  },
};

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => mockApp,
}));

describe('PluginOperations per-plugin hot reload UI', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('renders reload capability tags, version drift, and triggers per-plugin hotReload with node ACKs', async () => {
    mockRequest.mockImplementation(async (config: { url?: string; method?: string; data?: unknown }) => {
      if (config.url === 'clusterManagerPlugins:list') {
        return {
          data: {
            data: [
              {
                name: 'plugin-block-timeline',
                packageName: 'plugin-block-timeline',
                displayName: 'Timeline Block',
                version: '1.0.0',
                loadedVersion: '1.0.0',
                diskVersion: '1.0.0',
                enabled: true,
                installed: true,
                loaded: true,
                protected: false,
                reloadTier: 'client-only',
                pendingChanges: 'none',
                pureClientPlugin: true,
              },
              {
                name: 'plugin-block-embed-settings',
                packageName: 'plugin-block-embed-settings',
                displayName: 'Embed Settings',
                version: '1.0.0',
                loadedVersion: '1.0.0',
                diskVersion: '1.1.0',
                enabled: true,
                installed: true,
                loaded: true,
                protected: false,
                reloadTier: 'server-hot-swap',
                pendingChanges: 'server-and-client',
                hotReloadContractSupported: true,
              },
              {
                name: 'plugin-agent-orchestrator',
                packageName: 'plugin-agent-orchestrator',
                displayName: 'Agent Orchestrator',
                version: '2.0.0',
                loadedVersion: '2.0.0',
                diskVersion: '2.0.0',
                enabled: true,
                installed: true,
                loaded: true,
                protected: false,
                reloadTier: 'rolling-restart',
                pendingChanges: 'none',
                blockedReason: 'Stateful background workers require Rolling Restart.',
              },
            ],
          },
        };
      }

      if (config.url === 'clusterManagerPlugins:hotReload') {
        return {
          data: {
            data: {
              success: true,
              resolvedTier: 'server-hot-swap',
              restartRequired: false,
              nodes: [
                {
                  nodeId: 'app-1',
                  hostname: 'nocobase-app-1',
                  role: 'app',
                  status: 'reloaded',
                  durationMs: 42,
                  message: 'OK',
                },
              ],
            },
          },
        };
      }

      return { data: {} };
    });

    render(<PluginOperations />);

    await waitFor(() => {
      expect(screen.getByText('Timeline Block')).toBeTruthy();
      expect(screen.getByText('Embed Settings')).toBeTruthy();
      expect(screen.getByText('Agent Orchestrator')).toBeTruthy();
    });

    expect(screen.getByText('Client Refresh')).toBeTruthy();
    expect(screen.getByText('Hot-Swap')).toBeTruthy();
    expect(screen.getByText('Rolling Restart')).toBeTruthy();
    expect(screen.getByText('Server update on disk')).toBeTruthy();
    expect(screen.getByText('→ 1.1.0')).toBeTruthy();

    const embedReloadBtn = screen.getByLabelText('Hot reload Embed Settings');
    fireEvent.click(embedReloadBtn);

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith({
        url: 'clusterManagerPlugins:hotReload',
        method: 'post',
        data: { name: 'plugin-block-embed-settings', mode: 'auto', scope: 'cluster' },
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/nocobase-app-1 \(app\): reloaded in 42ms/)).toBeTruthy();
    });
  });

  it('displays Rolling Restart fallback button when hotReload reports schema/stateful block and opens deploy modal', async () => {
    mockRequest.mockImplementation(async (config: { url?: string }) => {
      if (config.url === 'clusterManagerPlugins:list') {
        return {
          data: {
            data: [
              {
                name: 'plugin-api-manager',
                packageName: 'plugin-api-manager',
                displayName: 'API Manager',
                version: '1.0.0',
                enabled: true,
                installed: true,
                loaded: true,
                protected: false,
                reloadTier: 'rolling-restart',
                pendingChanges: 'none',
              },
            ],
          },
        };
      }
      if (config.url === 'clusterManagerPlugins:hotReload') {
        return {
          data: {
            data: {
              success: false,
              resolvedTier: 'rolling-restart',
              restartRequired: true,
              fallbackReason: 'Koa middleware changes require Rolling Restart.',
              nodes: [],
            },
          },
        };
      }
      return { data: {} };
    });

    render(<PluginOperations />);

    await waitFor(() => {
      expect(screen.getByText('API Manager')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Hot reload API Manager'));

    await waitFor(() => {
      expect(screen.getByText('Koa middleware changes require Rolling Restart.')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Upload & Deploy (.tgz)'));
    await waitFor(() => {
      expect(screen.getByText('Upload & Hot-Deploy Plugin (.tgz)')).toBeTruthy();
    });
  });

  it('queues multiple .tgz files, submits batch FormData to deployPackages, and renders consolidated summary table', async () => {
    mockRequest.mockImplementation(async (config: { url?: string; method?: string; data?: unknown }) => {
      if (config.url === 'clusterManagerPlugins:list') {
        return { data: { data: [] } };
      }
      if (config.url === 'clusterManagerPlugins:deployPackages') {
        return {
          data: {
            data: {
              success: false,
              partialSuccess: true,
              total: 3,
              deployedCount: 1,
              restartRequiredCount: 1,
              failedCount: 1,
              skippedCount: 0,
              restartRequired: true,
              executionOrder: ['plugin-base-core@1.2.0', 'plugin-api-manager@2.0.0'],
              message: 'Processed 3 archive(s): 1 hot-deployed, 1 unpacked (Rolling Restart needed), 1 failed.',
              items: [
                {
                  fileName: 'corrupt.tgz',
                  status: 'failed',
                  restartRequired: false,
                  durationMs: 3,
                  message: 'Failed archive validation: incorrect header check',
                  error: 'incorrect header check',
                },
                {
                  fileName: 'plugin-base-core-1.2.0.tgz',
                  name: 'plugin-base-core',
                  packageName: 'plugin-base-core',
                  previousVersion: '1.1.0',
                  deployedVersion: '1.2.0',
                  status: 'deployed',
                  resolvedTier: 'server-hot-swap',
                  restartRequired: false,
                  durationMs: 48,
                  message: 'Deployed "plugin-base-core@1.2.0" and completed server-hot-swap hot-reload.',
                  nodes: [
                    {
                      nodeId: 'app-1',
                      hostname: 'nocobase-app-1',
                      role: 'app',
                      status: 'reloaded',
                      durationMs: 25,
                      message: 'OK',
                    },
                  ],
                },
                {
                  fileName: 'plugin-api-manager-2.0.0.tgz',
                  name: 'plugin-api-manager',
                  packageName: 'plugin-api-manager',
                  previousVersion: '1.9.0',
                  deployedVersion: '2.0.0',
                  status: 'restart_required',
                  resolvedTier: 'rolling-restart',
                  restartRequired: true,
                  durationMs: 31,
                  message: 'Unpacked "plugin-api-manager@2.0.0"; Rolling Restart is required.',
                },
              ],
            },
          },
        };
      }
      return { data: {} };
    });

    render(<PluginOperations />);

    fireEvent.click(screen.getByText('Upload & Deploy (.tgz)'));
    await waitFor(() => {
      expect(screen.getByText('Upload & Hot-Deploy Plugin (.tgz)')).toBeTruthy();
    });

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    expect(fileInput.multiple).toBe(true);

    const file1 = new File(['tgz-bytes-1'], 'corrupt.tgz', { type: 'application/gzip' });
    const file2 = new File(['tgz-bytes-2'], 'plugin-base-core-1.2.0.tgz', { type: 'application/gzip' });
    const file3 = new File(['tgz-bytes-3'], 'plugin-api-manager-2.0.0.tgz', { type: 'application/gzip' });

    fireEvent.change(fileInput, {
      target: { files: [file1, file2, file3] },
    });

    await waitFor(() => {
      expect(screen.getByText(/3 files/)).toBeTruthy();
      expect(screen.getByText('Clear list')).toBeTruthy();
      expect(screen.getByText('Deploy packages (3)')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Deploy packages (3)'));

    await waitFor(() => {
      const deployCall = mockRequest.mock.calls.find(
        (call) => (call[0] as { url?: string })?.url === 'clusterManagerPlugins:deployPackages',
      );
      expect(deployCall).toBeTruthy();
      const reqConfig = deployCall?.[0] as { method?: string; data?: FormData };
      expect(reqConfig.method).toBe('post');
      expect(reqConfig.data).toBeInstanceOf(FormData);
      expect(reqConfig.data?.getAll('files')).toHaveLength(3);
      expect(reqConfig.data?.get('continueOnError')).toBe('true');
      expect(reqConfig.data?.get('autoReload')).toBe('true');
    });

    await waitFor(() => {
      expect(screen.getByText('Batch package deployment summary')).toBeTruthy();
      expect(screen.getByText('Execution order: plugin-base-core@1.2.0 → plugin-api-manager@2.0.0')).toBeTruthy();
      expect(screen.getByText('Hot-Deployed')).toBeTruthy();
      expect(screen.getByText('Failed (Ignored)')).toBeTruthy();
      expect(screen.getByText('Unpacked — Needs Restart')).toBeTruthy();
      expect(screen.getByText('1.1.0 → 1.2.0')).toBeTruthy();
    });
  });
});
