/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { GitDeployPipelinesPage } from '../components/GitDeployPipelinesPage';

interface RecordedApiCall {
  url: string;
  method: string;
  params?: unknown;
  data?: unknown;
}

const mocks = vi.hoisted(() => {
  const i18n = {
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      let out = key;
      for (const [k, v] of Object.entries(opts)) {
        if (k !== 'ns') {
          out = out.replace(`{{${k}}}`, String(v));
        }
      }
      return out;
    },
  };
  const calls: RecordedApiCall[] = [];
  const pipelines = [
    {
      id: 1,
      name: 'Portal Main CI/CD',
      enabled: true,
      gitRepositoryId: 5,
      gitRepositoryName: 'nocobase-portal',
      gitRepositoryUrl: 'https://github.com/org/nocobase-portal',
      branch: 'main',
      pollIntervalSec: 300,
      lastKnownSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971',
      lastCheckedAt: '2026-11-30T00:00:00.000Z',
      lastCheckError: null,
      injectGitEnv: true,
      imageTagEnvName: 'IMAGE_TAG',
      imageTagTemplate: '{{shortSha}}',
      buildInstanceId: 1,
      buildEndpointId: 2,
      buildStackId: 10,
      buildStackName: 'portal-image-builder',
      buildRepullImage: true,
      buildPrune: false,
      buildWaitMode: 'container_exit_zero' as const,
      buildTimeoutMs: 900_000,
      deployEnabled: true,
      deployInstanceId: 1,
      deployEndpointId: 2,
      deployStackId: 20,
      deployStackName: 'portal-runtime-ha',
      deployRepullImage: true,
      deployPrune: false,
      deployTimeoutMs: 600_000,
      lastRunId: 7,
      lastRunState: 'succeeded' as const,
      lastRunAt: '2026-11-30T00:05:00.000Z',
    },
  ];
  const requestMock = vi.fn(async (cfg: { url: string; method?: string; params?: unknown; data?: unknown }) => {
    calls.push({
      url: cfg.url,
      method: String(cfg.method ?? 'get').toUpperCase(),
      params: cfg.params,
      data: cfg.data,
    });
    if (cfg.url === 'portainerWorkflow:listPipelines') {
      return { data: { data: pipelines } };
    }
    if (cfg.url === 'portainerWorkflow:listInstances') {
      return { data: { data: [{ id: 1, name: 'Main Portainer', isDefault: true, enabled: true }] } };
    }
    if (cfg.url === 'portainerWorkflow:listGitRepositories') {
      return {
        data: {
          data: [
            {
              id: 5,
              name: 'nocobase-portal',
              repoUrl: 'https://github.com/org/nocobase-portal',
              defaultBranch: 'main',
            },
          ],
        },
      };
    }
    if (cfg.url === 'portainerWorkflow:checkPipelineNow') {
      return { data: { data: { changed: false, headSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971' } } };
    }
    if (cfg.url === 'portainerWorkflow:runPipelineNow') {
      return {
        data: {
          data: {
            id: 8,
            pipelineId: 1,
            gitRepositoryId: 5,
            branch: 'main',
            commitSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971',
            triggeredBy: 'manual',
            state: 'queued',
            currentStage: 'queued',
            deployEnabled: true,
          },
        },
      };
    }
    if (cfg.url === 'portainerWorkflow:listPipelineRuns') {
      return {
        data: {
          data: {
            rows: [
              {
                id: 8,
                pipelineId: 1,
                gitRepositoryId: 5,
                branch: 'main',
                commitSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971',
                triggeredBy: 'manual',
                state: 'succeeded',
                currentStage: 'done',
                deployEnabled: true,
                durationMs: 4200,
              },
            ],
          },
        },
      };
    }
    return { data: { data: {} } };
  });

  const apiClient = { request: requestMock };

  return {
    i18n,
    apiClient,
    calls,
    pipelines,
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  };
});

vi.mock('@ant-design/icons', () => ({
  BranchesOutlined: () => null,
  CheckCircleOutlined: () => null,
  DeleteOutlined: () => null,
  EditOutlined: () => null,
  HistoryOutlined: () => null,
  PlayCircleOutlined: () => null,
  PlusOutlined: () => null,
  ReloadOutlined: () => null,
  SyncOutlined: () => null,
}));

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({
    i18n: mocks.i18n,
    apiClient: mocks.apiClient,
  }),
}));

vi.mock('antd', async () => {
  const actual = await vi.importActual<typeof import('antd')>('antd');
  return {
    ...actual,
    Popconfirm: (props: { children: React.ReactElement; onConfirm?: () => void }) => {
      const child = props.children as React.ReactElement<{ onClick?: React.MouseEventHandler<HTMLElement> }>;
      return React.cloneElement(child, {
        onClick: (event: React.MouseEvent<HTMLElement>) => {
          child.props.onClick?.(event);
          props.onConfirm?.();
        },
      });
    },
    message: {
      success: mocks.success,
      info: mocks.info,
      error: mocks.error,
    },
  };
});

describe('GitDeployPipelinesPage UI', () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    vi.clearAllMocks();
  });

  afterEach(cleanup);

  it('renders configured Git build & deploy pipelines, checks branch, toggles runtime deploy, and triggers Run now', async () => {
    render(<GitDeployPipelinesPage />);

    expect(await screen.findByText('Portal Main CI/CD')).toBeInTheDocument();
    expect(screen.getByText('nocobase-portal')).toBeInTheDocument();
    expect(screen.getByText('18770ad')).toBeInTheDocument();
    expect(screen.getByText('portal-image-builder (#10)')).toBeInTheDocument();
    expect(screen.getByText('Wait ExitCode = 0')).toBeInTheDocument();
    expect(screen.getByText('portal-runtime-ha (#20)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Check branch: Portal Main CI/CD' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:checkPipelineNow',
          method: 'POST',
          params: { filterByTk: 1 },
        }),
      );
    });
    expect(mocks.info).toHaveBeenCalledWith('Branch main is up to date (18770ad)');

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle runtime deploy stack: Portal Main CI/CD' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:updatePipeline',
          method: 'POST',
          params: { filterByTk: 1 },
          data: { values: { deployEnabled: false } },
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run now: Portal Main CI/CD' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:runPipelineNow',
          method: 'POST',
          params: { filterByTk: 1 },
        }),
      );
    });
    expect(mocks.success).toHaveBeenCalledWith('Started pipeline run #8');
    expect(await screen.findByText('#8')).toBeInTheDocument();
  });

  it('opens the Add Git Pipeline modal with two-stage build and optional runtime deploy controls', async () => {
    render(<GitDeployPipelinesPage />);
    await screen.findByText('Portal Main CI/CD');

    fireEvent.click(screen.getByRole('button', { name: /Add Git Pipeline/i }));
    expect(await screen.findByText('1. Git Branch Schedule & Variables')).toBeInTheDocument();
    expect(screen.getByText('2. Step 1 — Build Stack or In-Place Build & Deploy Stack')).toBeInTheDocument();
    expect(screen.getByText('3. Step 2 — Runtime Compose Stack Deploy (Optional)')).toBeInTheDocument();
    expect(
      screen.getByText('Wait for builder container(s) to finish with ExitCode = 0 (one-shot image builder)'),
    ).toBeInTheDocument();
  });
});
