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
import { PortainerContainersPage } from '../components/PortainerContainersPage';
import { PortainerImagesPage } from '../components/PortainerImagesPage';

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
    if (cfg.url === 'portainerWorkflow:getPipelineRunLogs') {
      return {
        data: {
          data: {
            run: {
              id: 7,
              pipelineId: 1,
              gitRepositoryId: 5,
              branch: 'main',
              commitSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971',
              triggeredBy: 'schedule',
              state: 'running',
              currentStage: 'build',
              deployEnabled: true,
            },
            pipelineName: 'Portal Main CI/CD',
            pipelineLogs: '2026-12-05T09:00:00Z [PIPELINE_BUILD] Step 1 building image...',
            buildLive: {
              stage: 'build',
              stackId: 10,
              stackName: 'portal-image-builder',
              endpointId: 2,
              instanceId: 1,
              containers: [
                {
                  id: 'abcdef123456',
                  name: 'builder-1',
                  image: 'moby/buildkit:latest',
                  state: 'running',
                  status: 'Up 4s',
                  healthy: true,
                },
              ],
              selectedContainerId: 'abcdef123456',
              containerLogs: 'Step 2/4 : RUN yarn build',
            },
            deployLive: null,
            fetchedAt: '2026-12-05T09:00:05Z',
          },
        },
      };
    }
    if (cfg.url === 'portainerWorkflow:listEndpoints') {
      return { data: { data: [{ id: 2, name: 'Prod Docker', type: 1, status: 1 }] } };
    }
    if (cfg.url === 'portainerWorkflow:listContainers') {
      return {
        data: {
          data: {
            instanceId: 1,
            instanceName: 'Main Portainer',
            endpointId: null,
            endpoints: [{ id: 2, name: 'Prod Docker', type: 1, status: 1 }],
            containers: [
              {
                id: '999999123456',
                fullId: '99999912345678909999991234567890',
                name: 'portal-runtime-web-1',
                service: 'web',
                stackName: 'portal-runtime-ha',
                stackId: 20,
                endpointId: 2,
                endpointName: 'Prod Docker',
                image: 'registry.local/portal:latest',
                state: 'running',
                status: 'Up 15 minutes (healthy)',
                healthy: true,
                ports: ['0.0.0.0:13000->80/tcp'],
                ipAddresses: ['172.18.0.4'],
                networks: [{ name: 'portal_net', ipAddress: '172.18.0.4' }],
                mounts: [{ type: 'volume', name: 'portal_uploads', destination: '/app/storage', rw: true }],
                stats: {
                  cpuPercent: 12.5,
                  memUsageBytes: 268_435_456,
                  memLimitBytes: 1_073_741_824,
                  memPercent: 25,
                  netRxBytes: 4096,
                  netTxBytes: 2048,
                  blockReadBytes: 0,
                  blockWriteBytes: 0,
                  pids: 14,
                },
              },
              {
                id: '111111222222',
                fullId: '11111122222233331111112222223333',
                name: 'portal-worker-stopped',
                service: 'worker',
                stackName: 'portal-runtime-ha',
                stackId: 20,
                endpointId: 2,
                endpointName: 'Prod Docker',
                image: 'registry.local/portal:old',
                state: 'exited',
                status: 'Exited (0) 2 hours ago',
                healthy: false,
                ports: [],
                ipAddresses: [],
                networks: [{ name: 'portal_net' }],
                mounts: [],
                stats: null,
              },
            ],
            summary: {
              totalCount: 2,
              filteredCount: 2,
              runningCount: 1,
              stoppedCount: 1,
              unhealthyCount: 0,
            },
            filterOptions: {
              stacks: ['portal-runtime-ha'],
              services: ['web', 'worker'],
              states: ['exited', 'running'],
              networks: ['portal_net'],
              images: ['registry.local/portal:latest', 'registry.local/portal:old'],
              volumes: ['portal_uploads'],
            },
            page: 1,
            pageSize: 15,
            sampledAt: '2026-12-05T09:00:00Z',
          },
        },
      };
    }
    if (cfg.url === 'portainerWorkflow:controlContainer') {
      return { data: { data: { ok: true } } };
    }
    if (cfg.url === 'portainerWorkflow:getContainerLogs') {
      return { data: { data: { logs: '2026-12-05T09:00:01Z listening on :13000\n' } } };
    }
    if (cfg.url === 'portainerWorkflow:listImages') {
      return {
        data: {
          data: {
            instanceId: 1,
            instanceName: 'Main Portainer',
            endpointId: 2,
            endpoints: [{ id: 2, name: 'Prod Docker', type: 1, status: 1 }],
            pipelineId: 1,
            matchedRepositories: ['registry.local/portal'],
            images: [
              {
                id: 'sha256:aaaa111122223333',
                shortId: 'aaaa11112222',
                endpointId: 2,
                endpointName: 'Prod Docker',
                repoTags: ['registry.local/portal:18770ad'],
                repositories: ['registry.local/portal'],
                repoDigests: [],
                sizeBytes: 104_857_600,
                sharedSizeBytes: 0,
                created: 1764800000,
                dangling: false,
                inUse: false,
                usedByContainers: [],
                matchedRun: {
                  runId: 7,
                  pipelineId: 1,
                  pipelineName: 'Portal Main CI/CD',
                  commitSha: '18770ada528b8dc5ed6bc7bc406a46bfa9c14971',
                  branch: 'main',
                  state: 'succeeded',
                },
              },
              {
                id: 'sha256:bbbb444455556666',
                shortId: 'bbbb44445555',
                endpointId: 2,
                endpointName: 'Prod Docker',
                repoTags: ['registry.local/portal:latest'],
                repositories: ['registry.local/portal'],
                repoDigests: [],
                sizeBytes: 108_000_000,
                sharedSizeBytes: 0,
                created: 1764800100,
                dangling: false,
                inUse: true,
                usedByContainers: [
                  {
                    id: '999999123456',
                    name: 'portal-runtime-web-1',
                    serviceName: 'web',
                    stackName: 'portal-runtime-ha',
                    state: 'running',
                  },
                ],
              },
            ],
            summary: {
              totalCount: 2,
              inUseCount: 1,
              unusedCount: 1,
              danglingCount: 0,
              totalSizeBytes: 212_857_600,
              unusedSizeBytes: 104_857_600,
            },
            sampledAt: '2026-12-05T09:00:00Z',
          },
        },
      };
    }
    if (cfg.url === 'portainerWorkflow:deleteImage') {
      return { data: { data: { ok: true } } };
    }
    if (cfg.url === 'portainerWorkflow:cleanupImages') {
      return {
        data: {
          data: {
            dryRun: true,
            endpointId: 2,
            instanceId: 1,
            deletedImagesCount: 1,
            untaggedCount: 0,
            danglingPrunedCount: 0,
            reclaimedBytes: 104_857_600,
            buildCacheReclaimedBytes: 0,
            totalReclaimedBytes: 104_857_600,
            deletedRefs: ['registry.local/portal:18770ad'],
            errors: [],
            candidates: [
              {
                id: 'sha256:aaaa111122223333',
                shortId: 'aaaa11112222',
                targetRef: 'sha256:aaaa111122223333',
                repoTags: ['registry.local/portal:18770ad'],
                sizeBytes: 104_857_600,
                dangling: false,
                decision: 'delete_image',
                reason: 'Unused image exceeding keep=0',
              },
            ],
            executedAt: '2026-12-05T09:00:00Z',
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
  AppstoreOutlined: () => null,
  BranchesOutlined: () => null,
  CheckCircleOutlined: () => null,
  ClearOutlined: () => null,
  CloseCircleOutlined: () => null,
  DeleteOutlined: () => null,
  EditOutlined: () => null,
  EyeOutlined: () => null,
  FileTextOutlined: () => null,
  HistoryOutlined: () => null,
  PauseCircleOutlined: () => null,
  PlayCircleOutlined: () => null,
  PlusOutlined: () => null,
  ReloadOutlined: () => null,
  SyncOutlined: () => null,
  TagOutlined: () => null,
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
    expect(screen.getByText('4. Image Management & Auto-Cleanup Rule (Optional)')).toBeInTheDocument();
  });

  it('opens live Build & Deploy Logs drawer from pipeline row', async () => {
    render(<GitDeployPipelinesPage />);
    await screen.findByText('Portal Main CI/CD');

    fireEvent.click(screen.getByRole('button', { name: 'Logs: Portal Main CI/CD' }));
    expect(await screen.findByText(/Step 1 building image/i)).toBeInTheDocument();
    expect(mocks.calls).toContainEqual(
      expect.objectContaining({
        url: 'portainerWorkflow:getPipelineRunLogs',
        method: 'GET',
      }),
    );
  });

  it('renders PortainerImagesPage with environment, container service usage, retag modal, delete action, and dry-run cleanup preview', async () => {
    render(<PortainerImagesPage />);
    expect(await screen.findByText('registry.local/portal:18770ad')).toBeInTheDocument();
    expect(screen.getAllByText('Prod Docker (#2)').length).toBeGreaterThan(0);
    expect(screen.getByText('web')).toBeInTheDocument();
    expect(screen.getByText('portal-runtime-web-1')).toBeInTheDocument();
    expect(screen.getByText('#7')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retag registry.local/portal:18770ad' }));
    expect(await screen.findByText('Retag / Add Image Tag')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete registry.local/portal:18770ad' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:deleteImage',
          method: 'POST',
          data: expect.objectContaining({
            endpointId: 2,
            targetRef: 'registry.local/portal:18770ad',
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Cleanup Unused Rule/i }));
    expect(await screen.findByText('Cleanup Unused Images by Retention Rule')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Preview \(Dry Run\)/i }));
    expect(await screen.findByText('Will Delete')).toBeInTheDocument();
  });

  it('renders PortainerContainersPage with service, environment, stack, network/IP, volume, CPU/mem, and start/stop/restart/logs/remove actions', async () => {
    render(<PortainerContainersPage />);
    expect(await screen.findByText('portal-runtime-web-1')).toBeInTheDocument();
    expect(screen.getByText('portal-worker-stopped')).toBeInTheDocument();
    expect(screen.getByText('web')).toBeInTheDocument();
    expect(screen.getByText('portal_net: 172.18.0.4')).toBeInTheDocument();
    expect(screen.getByText('0.0.0.0:13000->80/tcp')).toBeInTheDocument();
    expect(screen.getByText('portal_uploads')).toBeInTheDocument();
    expect(screen.getByText('12.50%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start portal-worker-stopped' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:controlContainer',
          method: 'POST',
          data: expect.objectContaining({
            endpointId: 2,
            containerId: '11111122222233331111112222223333',
            operation: 'start',
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Stop portal-runtime-web-1' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:controlContainer',
          method: 'POST',
          data: expect.objectContaining({
            endpointId: 2,
            containerId: '99999912345678909999991234567890',
            operation: 'stop',
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Restart portal-runtime-web-1' }));
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:controlContainer',
          method: 'POST',
          data: expect.objectContaining({
            endpointId: 2,
            containerId: '99999912345678909999991234567890',
            operation: 'restart',
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Logs portal-runtime-web-1' }));
    expect(await screen.findByText(/listening on :13000/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove portal-worker-stopped' }));
    expect(await screen.findByText('Remove Container')).toBeInTheDocument();
    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    fireEvent.click(removeButtons[removeButtons.length - 1]);
    await waitFor(() => {
      expect(mocks.calls).toContainEqual(
        expect.objectContaining({
          url: 'portainerWorkflow:controlContainer',
          method: 'POST',
          data: expect.objectContaining({
            endpointId: 2,
            containerId: '11111122222233331111112222223333',
            operation: 'remove',
            force: false,
            removeVolumes: false,
          }),
        }),
      );
    });
  });
});
