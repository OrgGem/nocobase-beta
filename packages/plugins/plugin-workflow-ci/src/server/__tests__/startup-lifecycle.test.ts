/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
