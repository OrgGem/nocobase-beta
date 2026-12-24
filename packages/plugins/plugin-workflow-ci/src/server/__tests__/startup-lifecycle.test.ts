/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EventEmitter } from 'node:events';
import { JOB_STATUS } from '@nocobase/plugin-workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CI_GATE_RUNS_COLLECTION, CI_MANAGED_WORKFLOW_KEY } from '../../shared/constants';
import ScrubStackSnapshots from '../migrations/20261224000001-scrub-stack-snapshots';
import { CiGateWorkflowService } from '../services/CiGateWorkflowService';

describe('CiGateWorkflowService startup catch-up lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('triggers reconcile and MR poll after startup catch-up delay and cancels cleanly on stop', async () => {
    vi.useFakeTimers();
    const app = Object.assign(new EventEmitter(), {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      pm: { get: vi.fn(() => undefined) },
      db: { getRepository: vi.fn(() => ({ findOne: vi.fn(async () => null) })) },
    });
    const workflow = { serving: () => true };

    const service = new CiGateWorkflowService(app as never, workflow as never, {} as never, {} as never, {} as never);
    const provisionSpy = vi.spyOn(service, 'provisionManagedWorkflow').mockResolvedValue(null);
    const reconcileSpy = vi.spyOn(service, 'reconcile').mockResolvedValue(undefined);
    const mrPollSpy = vi.spyOn(service, 'pollDueMergeRequests').mockResolvedValue(0);

    await service.start();
    expect(provisionSpy).toHaveBeenCalledTimes(1);
    expect(reconcileSpy).not.toHaveBeenCalled();
    expect(mrPollSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    expect(mrPollSpy).toHaveBeenCalledTimes(1);

    await service.stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    expect(mrPollSpy).toHaveBeenCalledTimes(1);
  });

  it('does not fail a gate run that transitions to promoting_deploy while reconcile sweeps waiting approvals', async () => {
    const staleWaitingRow = {
      get: (key: string) => ({ id: 42, pendingJobId: 99, state: 'waiting_approval', approvalState: 'pending' })[key],
    };
    const freshlyApprovedRow = {
      get: (key: string) => ({ id: 42, pendingJobId: 99, state: 'promoting_deploy', approvalState: 'approved' })[key],
    };
    const resolvedJob = {
      status: JOB_STATUS.RESOLVED,
      getExecution: vi.fn(),
    };
    const gateRepo = {
      find: vi.fn(async ({ filter }: { filter?: Record<string, unknown> }) =>
        filter?.state === 'waiting_approval' ? [staleWaitingRow] : [],
      ),
      findOne: vi.fn(async () => freshlyApprovedRow),
    };
    const repos: Record<string, unknown> = {
      workflows: {
        findOne: vi.fn(async ({ filter }: { filter?: Record<string, unknown> }) =>
          filter?.key === CI_MANAGED_WORKFLOW_KEY ? { id: 1 } : null,
        ),
      },
      [CI_GATE_RUNS_COLLECTION]: gateRepo,
      jobs: { findOne: vi.fn(async () => resolvedJob) },
    };
    const app = Object.assign(new EventEmitter(), {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      pm: { get: vi.fn(() => undefined) },
      db: { getRepository: vi.fn((name: string) => repos[name]) },
    });
    const workflow = { serving: () => true };
    const gitFeedback = { flushOutboxBatch: vi.fn(async () => 0) };

    const service = new CiGateWorkflowService(
      app as never,
      workflow as never,
      gitFeedback as never,
      {} as never,
      {} as never,
    );
    const failSpy = vi.spyOn(service, 'markGateRunFailed').mockResolvedValue(undefined);

    await service.reconcile();
    expect(gateRepo.findOne).toHaveBeenCalledWith({ filterByTk: 42 });
    expect(failSpy).not.toHaveBeenCalled();
  });

  it('scrubs jobs before clearing the gate row and reads gate runs in projected batches', async () => {
    const order: string[] = [];
    const snapshot = { env: [{ name: 'DB_PASSWORD', value: 'p4ss' }] };
    const runModel = {
      get: (key: string) =>
        ({
          id: 7,
          executionId: 88,
          deployTargetSummary: { detail: 'ok', previousGoodSnapshot: snapshot, updatedGoodSnapshot: snapshot },
        })[key],
      update: vi.fn(async (values: Record<string, unknown>) => {
        order.push(`run:${JSON.stringify(values.deployTargetSummary)}`);
      }),
    };
    const jobModel = {
      get: (key: string) =>
        ({
          id: 501,
          result: { gateRunId: 7, promotion: { detail: 'ok', updatedGoodSnapshot: snapshot } },
        })[key],
      update: vi.fn(async (values: Record<string, unknown>) => {
        order.push(`job:${JSON.stringify(values.result)}`);
      }),
    };
    const runsRepo = { find: vi.fn(async () => [runModel]) };
    const jobsRepo = { find: vi.fn(async () => [jobModel]) };
    const db = {
      getCollection: vi.fn((name: string) => (name === 'jobs' ? {} : null)),
      getRepository: vi.fn((name: string) => (name === 'jobs' ? jobsRepo : runsRepo)),
    };

    await new ScrubStackSnapshots({ db } as never).up();

    expect(runsRepo.find).toHaveBeenCalledWith({
      filter: { id: { $gt: 0 }, deployTargetSummary: { $ne: null } },
      fields: ['id', 'deployTargetSummary', 'executionId'],
      sort: ['id'],
      limit: 100,
    });
    expect(jobsRepo.find).toHaveBeenCalledWith({
      filter: { executionId: 88 },
      fields: ['id', 'result'],
    });
    expect(order).toEqual(['job:{"gateRunId":7,"promotion":{"detail":"ok"}}', 'run:{"detail":"ok"}']);
  });
});
