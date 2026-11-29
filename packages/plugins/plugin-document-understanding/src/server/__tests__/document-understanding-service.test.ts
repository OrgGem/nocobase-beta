/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DU_RUNTIME_ACTIONS, type DuPrincipal } from '../services/DuAccessService';
const principal: DuPrincipal = {
  roleName: 'tester',
  enabled: true,
  kind: 'nocobase_user',
  userId: 1,
  tenantId: 'default',
  allowedBusinesses: ['*'],
  allowedActions: ['*'],
  allowedPipelineIds: [1],
  requestDefaults: {},
  lockedFields: [],
  runtimeActions: [...DU_RUNTIME_ACTIONS],
};
import { DocumentUnderstandingService } from '../services/DocumentUnderstandingService';

// Repository.findOne() resolves to a Sequelize model whose attributes are prototype
// getters, so `{ ...model }` yields an empty object. Mirror that here so the mock
// cannot pass code that spreads the model directly.
function modelLike<T extends object>(attributes: T): T {
  const proto: Record<string, unknown> = { toJSON: () => ({ ...attributes }) };
  for (const [key, value] of Object.entries(attributes)) {
    Object.defineProperty(proto, key, { get: () => value, enumerable: true });
  }
  return Object.create(proto) as T;
}

describe('DocumentUnderstandingService configuration exposure', () => {
  const config = {
    id: 1,
    baseUrl: 'https://processor.example.com',
    authType: 'bearer',
    authKey: 'super-secret-token',
    webhookSecret: 'webhook-secret',
    defaultTimeout: 30000,
    defaultRetries: 2,
    pollInterval: 5000,
    pollTimeout: 300000,
  };

  it('does not expose stored secrets to a browser caller', async () => {
    const db = {
      getRepository: () => ({ findOne: vi.fn().mockResolvedValue(modelLike(config)) }),
    };
    const service = new DocumentUnderstandingService({ logger: {} } as never, db as never);

    await expect(service.getConfigForClient()).resolves.toEqual({
      id: 1,
      baseUrl: 'https://processor.example.com',
      authType: 'bearer',
      authHeaderName: undefined,
      defaultTimeout: 30000,
      defaultRetries: 2,
      pollInterval: 5000,
      pollTimeout: 300000,
      hasAuthKey: true,
      hasWebhookSecret: true,
    });
  });

  it('keeps existing secrets when an update omits them', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const db = {
      getRepository: () => ({ findOne: vi.fn().mockResolvedValue(modelLike(config)), update }),
    };
    const service = new DocumentUnderstandingService({ logger: {} } as never, db as never);

    await service.updateConfig({ baseUrl: 'https://new-processor.example.com', authKey: '' });

    expect(update).toHaveBeenCalledWith({
      filterByTk: 1,
      values: { baseUrl: 'https://new-processor.example.com' },
    });
  });
});

function createExecutor(pipeline: Record<string, unknown>) {
  const jobsRepo = { create: vi.fn() };
  const db = {
    getRepository: vi.fn((name: string) =>
      name === 'doc_understanding_pipelines' ? { findOne: vi.fn().mockResolvedValue(pipeline) } : jobsRepo,
    ),
  };
  return { db, jobsRepo };
}

describe('Pipeline execution guards', () => {
  it('rejects a disabled pipeline before creating a job', async () => {
    const { db, jobsRepo } = createExecutor({ id: 1, enabled: false, steps: [] });
    const { PipelineExecutor } = await import('../services/PipelineExecutor');
    const executor = new PipelineExecutor(db as never, {} as never, { error: vi.fn() });

    await expect(executor.execute(1, {}, [], 1, { principal })).rejects.toThrow('disabled');
    expect(jobsRepo.create).not.toHaveBeenCalled();
  });

  it('rejects execution when NocoBase Workflow Queue adapter is not active', async () => {
    const { db, jobsRepo } = createExecutor({ id: 1, name: 'enabled-pipe', enabled: true, steps: [] });
    const { PipelineExecutor } = await import('../services/PipelineExecutor');
    const executor = new PipelineExecutor(
      db as never,
      {} as never,
      { error: vi.fn() },
      'node-a',
      undefined,
      () => undefined,
    );

    await expect(executor.execute(1, {}, [], 1, { principal })).rejects.toThrow('Workflow Queue');
    expect(jobsRepo.create).not.toHaveBeenCalled();
  });
});
