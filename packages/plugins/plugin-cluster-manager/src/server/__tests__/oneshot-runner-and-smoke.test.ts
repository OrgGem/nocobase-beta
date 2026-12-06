// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import type { Application } from '@nocobase/server';
import { CLUSTER_HOT_RELOAD_COMPLETED_EVENT, emitClusterHotReloadCompleted } from '../actions/plugin-operations';
import { DockerAdapter, LABEL_DEADLINE_MS, LABEL_ONESHOT, type DockerClientLike } from '../orchestrator/docker-adapter';
import {
  K8sAdapter,
  K8S_LABEL_ONESHOT,
  type K8sAppsApiLike,
  type K8sBatchApiLike,
  type K8sCoreApiLike,
} from '../orchestrator/k8s-adapter';

describe('Cluster Manager v1.7.0 — Isolated One-Shot Runners & Hot-Reload Smoke Hook', () => {
  it('launches Docker one-shot runners with zero host env/bind inheritance, enforces oneshot guard, and reaps expired runners', async () => {
    const createdSpecs: Array<Record<string, unknown>> = [];
    const removedIds: string[] = [];
    const hostInspectSpy = vi.fn(async () => ({
      Config: {
        Image: 'nocobase-app:latest',
        Env: ['DB_PASSWORD=super-secret-db-pass', 'APP_KEY=top-secret-app-key'],
      },
      HostConfig: {
        Binds: ['/var/run/docker.sock:/var/run/docker.sock', 'app-storage:/app/nocobase/storage'],
      },
      NetworkSettings: {
        Networks: { 'nocobase-internal': {} },
      },
    }));

    let oneShotState: 'running' | 'exited' = 'running';
    let oneShotExitCode = 0;

    const mockDocker: DockerClientLike = {
      ping: async () => 'OK',
      listNetworks: async () => [],
      getNetwork: () => ({ connect: async () => ({}) }),
      listContainers: async () => [
        {
          Id: 'expired-oneshot-111',
          Names: ['/nb-ci-expired'],
          State: 'running',
          Image: 'playwright:v1.50',
          Created: Math.floor(Date.now() / 1000) - 900,
          Labels: {
            [LABEL_ONESHOT]: 'true',
            [LABEL_DEADLINE_MS]: String(Date.now() - 5_000),
          },
        },
        {
          Id: 'active-oneshot-222',
          Names: ['/nb-ci-active'],
          State: 'running',
          Image: 'playwright:v1.50',
          Created: Math.floor(Date.now() / 1000),
          Labels: {
            [LABEL_ONESHOT]: 'true',
            [LABEL_DEADLINE_MS]: String(Date.now() + 300_000),
          },
        },
      ],
      createContainer: async (opts) => {
        createdSpecs.push(opts);
        return {
          id: 'oneshot-runner-999',
          inspect: async () => ({
            Config: { Labels: opts.Labels as Record<string, string> },
            State: { Status: oneShotState, ExitCode: oneShotExitCode },
          }),
          start: async () => {},
          stop: async () => {},
          remove: async () => {
            removedIds.push('oneshot-runner-999');
          },
          stats: async () => ({
            cpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
            precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
            memory_stats: {},
          }),
          logs: async () => '2026-12-06T09:00:00Z All suite assertions passed\n',
        };
      },
      getContainer: (id: string) => {
        if (id === 'oneshot-runner-999') {
          return {
            id,
            inspect: async () => ({
              Config: {
                Labels: {
                  [LABEL_ONESHOT]: 'true',
                  [LABEL_DEADLINE_MS]: String(Date.now() + 60_000),
                },
              },
              State: { Status: oneShotState, ExitCode: oneShotExitCode },
            }),
            start: async () => {},
            stop: async () => {},
            remove: async () => {
              removedIds.push(id);
            },
            stats: async () => ({
              cpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              memory_stats: {},
            }),
            logs: async () => '2026-12-06T09:00:00Z All suite assertions passed\n',
          };
        }
        if (id === 'expired-oneshot-111') {
          return {
            id,
            inspect: async () => ({
              Config: {
                Labels: {
                  [LABEL_ONESHOT]: 'true',
                  [LABEL_DEADLINE_MS]: String(Date.now() - 5_000),
                },
              },
              State: { Status: 'running', ExitCode: 0 },
            }),
            start: async () => {},
            stop: async () => {},
            remove: async () => {
              removedIds.push(id);
            },
            stats: async () => ({
              cpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              memory_stats: {},
            }),
            logs: async () => '',
          };
        }
        if (id === 'worker-container-777') {
          return {
            id,
            inspect: async () => ({
              Config: {
                Labels: {
                  'orchestrator.managed': 'true',
                  'orchestrator.stack': 'worker-pool',
                },
              },
              State: { Status: 'running', ExitCode: 0 },
            }),
            start: async () => {},
            stop: async () => {},
            remove: async () => {
              removedIds.push(id);
            },
            stats: async () => ({
              cpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
              memory_stats: {},
            }),
            logs: async () => '',
          };
        }
        return {
          id,
          inspect: hostInspectSpy,
          start: async () => {},
          stop: async () => {},
          remove: async () => {},
          stats: async () => ({
            cpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
            precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
            memory_stats: {},
          }),
          logs: async () => '',
        };
      },
    };

    const adapter = new DockerAdapter({ dockerClient: mockDocker });
    const launched = await adapter.launchOneShotRunner({
      name: 'nb-ci-gate-10-e2e',
      image: 'playwright:v1.50',
      command: 'npx playwright test',
      envVars: {
        CI: 'true',
        TEST_RUN_ID: '55',
        NOCOBASE_REPORT_TOKEN: 'tmcb_v2.scoped',
      },
      networks: ['qa-isolated-net'],
      timeoutSeconds: 180,
      resourceLimits: { memory: '1Gi' },
    });

    expect(launched.runnerId).toBe('oneshot-runner-999');
    expect(hostInspectSpy).not.toHaveBeenCalled();
    expect(createdSpecs).toHaveLength(1);

    const spec = createdSpecs[0];
    const envArr = spec.Env as string[];
    expect(envArr).toContain('NOCOBASE_REPORT_TOKEN=tmcb_v2.scoped');
    expect(envArr.some((e) => e.includes('DB_PASSWORD') || e.includes('APP_KEY'))).toBe(false);

    const hostCfg = spec.HostConfig as {
      Binds: string[];
      RestartPolicy: { Name: string };
      SecurityOpt: string[];
      NetworkMode?: string;
    };
    expect(hostCfg.Binds).toEqual([]);
    expect(hostCfg.RestartPolicy).toEqual({ Name: 'no' });
    expect(hostCfg.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(hostCfg.NetworkMode).toBe('qa-isolated-net');

    const runningCheck = await adapter.inspectOneShotRunner('oneshot-runner-999');
    expect(runningCheck.settled).toBe(false);

    oneShotState = 'exited';
    oneShotExitCode = 2;
    const settledCheck = await adapter.inspectOneShotRunner('oneshot-runner-999');
    expect(settledCheck.settled).toBe(true);
    expect(settledCheck.exitCode).toBe(2);
    expect(settledCheck.errorMessage).toContain('exited with code 2');

    const logs = await adapter.readOneShotLogs('oneshot-runner-999');
    expect(logs).toContain('All suite assertions passed');

    // Non-oneshot worker containers MUST be rejected by removeOneShotRunner & inspectOneShotRunner!
    await expect(adapter.inspectOneShotRunner('worker-container-777')).rejects.toThrow('not an orchestrator one-shot');
    await expect(adapter.removeOneShotRunner('worker-container-777')).rejects.toThrow('Refusing to remove non-oneshot');

    const removed = await adapter.removeOneShotRunner('oneshot-runner-999');
    expect(removed).toBe(true);
    expect(removedIds).toContain('oneshot-runner-999');

    const reaped = await adapter.reapExpiredOneShotRunners();
    expect(reaped).toEqual(['expired-oneshot-111']);
  });

  it('launches Kubernetes batch/v1 Jobs with restartPolicy=Never, backoffLimit=0, automountServiceAccountToken=false, and reads pod logs/exit status', async () => {
    const createdJobs: Array<{ ns: string; body: Record<string, unknown> }> = [];
    const deletedJobs: Array<{ name: string; ns: string; propagationPolicy?: string }> = [];
    let jobStatus: Record<string, unknown> = { active: 1 };

    const appsApi: K8sAppsApiLike = {
      readNamespacedDeployment: async () => ({ body: {} }),
      createNamespacedDeployment: async () => ({}),
      replaceNamespacedDeployment: async () => ({}),
    };

    const coreApi: K8sCoreApiLike = {
      listNamespacedPod: async () => ({
        body: {
          items: [
            {
              metadata: { name: 'nb-ci-gate-11-abcde' },
              status: {
                phase: 'Failed',
                containerStatuses: [
                  {
                    state: {
                      terminated: { exitCode: 3, reason: 'Error', message: 'Suite failed' },
                    },
                  },
                ],
              },
            },
          ],
        },
      }),
      readNamespacedPod: async () => ({ body: {} }),
      deleteNamespacedPod: async () => ({}),
      readNamespacedPodLog: async () => ({ body: 'K8s runner pod stdout output' }),
    };

    const batchApi: K8sBatchApiLike = {
      createNamespacedJob: async (ns, body) => {
        createdJobs.push({ ns, body });
        return { body: { metadata: { name: String((body.metadata as { name: string }).name) } } };
      },
      readNamespacedJob: async (name, ns) => ({
        body: {
          metadata: {
            name,
            namespace: ns,
            labels: name === 'worker-cron' ? { role: 'worker' } : { [K8S_LABEL_ONESHOT]: 'true' },
          },
          status: jobStatus,
        },
      }),
      deleteNamespacedJob: async (name, ns, _p, _d, _g, _o, propagationPolicy) => {
        deletedJobs.push({ name, ns, propagationPolicy });
        return {};
      },
    };

    const k8sAdapter = new K8sAdapter({
      namespace: 'nocobase-ci',
      appsApi,
      coreApi,
      batchApi,
    });

    const launched = await k8sAdapter.launchOneShotRunner({
      name: 'nb_ci_gate_11_Group#1',
      image: 'playwright:v1.50',
      command: 'npx playwright test',
      envVars: {
        TEST_RUN_ID: '88',
        NOCOBASE_REPORT_TOKEN: 'tmcb_v2.k8s',
      },
      timeoutSeconds: 240,
    });

    expect(launched.runnerId).toBe('nocobase-ci/nb-ci-gate-11-group-1');
    expect(createdJobs).toHaveLength(1);

    const jobBody = createdJobs[0].body;
    expect(jobBody.apiVersion).toBe('batch/v1');
    expect(jobBody.kind).toBe('Job');
    const jobSpec = jobBody.spec as {
      backoffLimit: number;
      activeDeadlineSeconds: number;
      ttlSecondsAfterFinished: number;
      template: {
        spec: {
          restartPolicy: string;
          automountServiceAccountToken: boolean;
          volumes?: unknown;
          containers: Array<{
            name: string;
            image: string;
            envFrom?: unknown;
            env: Array<{ name: string; value: string }>;
            securityContext: { allowPrivilegeEscalation: boolean };
          }>;
        };
      };
    };
    expect(jobSpec.backoffLimit).toBe(0);
    expect(jobSpec.activeDeadlineSeconds).toBe(240);
    expect(jobSpec.ttlSecondsAfterFinished).toBe(300);
    expect(jobSpec.template.spec.restartPolicy).toBe('Never');
    expect(jobSpec.template.spec.automountServiceAccountToken).toBe(false);
    expect(jobSpec.template.spec.volumes).toBeUndefined();
    expect(jobSpec.template.spec.containers[0].envFrom).toBeUndefined();
    expect(jobSpec.template.spec.containers[0].securityContext.allowPrivilegeEscalation).toBe(false);
    expect(jobSpec.template.spec.containers[0].env).toContainEqual({
      name: 'NOCOBASE_REPORT_TOKEN',
      value: 'tmcb_v2.k8s',
    });

    expect((await k8sAdapter.inspectOneShotRunner(launched.runnerId)).settled).toBe(false);

    jobStatus = { succeeded: 1 };
    expect(await k8sAdapter.inspectOneShotRunner(launched.runnerId)).toEqual({ settled: true, exitCode: 0 });

    jobStatus = { failed: 1, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }] };
    const failedInspect = await k8sAdapter.inspectOneShotRunner(launched.runnerId);
    expect(failedInspect.settled).toBe(true);
    expect(failedInspect.exitCode).toBe(3);

    const podLogs = await k8sAdapter.readOneShotLogs(launched.runnerId, 100);
    expect(podLogs).toBe('K8s runner pod stdout output');

    await expect(k8sAdapter.removeOneShotRunner('nocobase-ci/worker-cron')).rejects.toThrow(
      'Refusing to delete non-oneshot',
    );

    const deleted = await k8sAdapter.removeOneShotRunner(launched.runnerId);
    expect(deleted).toBe(true);
    expect(deletedJobs).toEqual([
      { name: 'nb-ci-gate-11-group-1', ns: 'nocobase-ci', propagationPolicy: 'Background' },
    ]);
  });

  it('emits cluster-manager:hot-reload-completed with operationId payload for downstream smoke deduplication', () => {
    const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const mockApp = {
      emit: (event: string, payload: Record<string, unknown>) => {
        events.push({ event, payload });
      },
    } as unknown as Application;

    emitClusterHotReloadCompleted(mockApp, {
      operationId: 'hotreload_op_12345',
      pluginName: 'plugin-advance-charts',
    });

    expect(events).toEqual([
      {
        event: CLUSTER_HOT_RELOAD_COMPLETED_EVENT,
        payload: {
          operationId: 'hotreload_op_12345',
          pluginName: 'plugin-advance-charts',
        },
      },
    ]);
  });
});
