/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import type { Application } from '@nocobase/server';
import { type Model, Transaction } from '@nocobase/database';
import { EXECUTION_STATUS } from '@nocobase/plugin-workflow';
import { COLLECTION_NAME } from '../shared/constants';
import { RUNS_COLLECTION } from '../shared/workflow';
import { blockSpecSchema, type SchemaSummary, type BlockSpec } from '../shared/blockSpec';
import type { WorkflowService } from './workflow';
import type PluginBuildVisualizationBlockServer from './plugin';
import { introspect } from './pipeline/introspector';
import { analyze } from './pipeline/analyzer';
import { validate } from './pipeline/validator';
import { generate } from './pipeline/generator';
import { buildFallbackSpec } from './pipeline/fallback';

export function getWorkflowService(app: Application): WorkflowService {
  const plugin = app.pm.get<PluginBuildVisualizationBlockServer>('plugin-build-visualization-block');
  if (!plugin?.workflowService)
    throw new Error(
      String(app.i18n.t('Managed workflow is unavailable or disabled', { ns: 'plugin-build-visualization-block' })),
    );
  return plugin.workflowService;
}

export async function requestBuild(
  service: WorkflowService,
  values: Record<string, unknown>,
  targetId?: string | number,
) {
  const flow = await service.requireFlow();
  const db = service.app.db;
  const lock = await service.app.lockManager.tryAcquire(
    'build-visualization:request:' + (targetId ?? randomUUID()),
    10_000,
  );
  return lock.runExclusive(async () => {
    const repo = db.getRepository(COLLECTION_NAME);
    const previous = targetId ? await repo.findOne({ filterByTk: targetId }) : null;
    if (previous?.get('buildRunId')) await service.cancel(previous.get('buildRunId'));
    return db.sequelize.transaction(
      { type: db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
      async (transaction) => {
        const runId = randomUUID();
        const patch = {
          ...values,
          status: 'building',
          buildPhase: 'queued',
          buildRunId: runId,
          buildQueuedAt: new Date(),
          buildStartedAt: null,
          buildHeartbeatAt: null,
          buildWorkerId: null,
          blockSpec: null,
          blockSchema: null,
          adjustments: null,
          usedFallback: false,
          errorMessage: null,
          buildLog: service.t('Build queued in workflow'),
        };
        let build = targetId ? await repo.findOne({ filterByTk: targetId, transaction, lock: true }) : null;
        if (targetId && !build) throw new Error(service.t('Build record not found'));
        if (build) await build.update(patch, { transaction });
        else build = await repo.create({ values: patch, transaction });
        const input = Object.fromEntries(
          ['requirement', 'dataSource', 'collections', 'primaryCollection', 'llmService', 'model'].map((key) => [
            key,
            build.get(key),
          ]),
        );
        await service.enqueue(build.id, input, runId, transaction, flow);
        return build;
      },
    );
  }, 60_000);
}

interface StageResult {
  kind: string;
  summary: SchemaSummary;
  spec: BlockSpec;
  usedFallback: boolean;
  error?: string;
  adjustments?: unknown;
  schema?: unknown;
}

export async function executeStage(
  service: WorkflowService,
  type: string,
  run: Model,
  previous: unknown,
  signal: AbortSignal,
): Promise<StageResult> {
  signal.throwIfAborted();
  const target = await service.app.db.getRepository(COLLECTION_NAME).findOne({
    filter: { id: run.get('targetId'), buildRunId: run.id, status: 'building' },
  });
  if (!target) throw new Error(service.t('Workflow request was canceled or superseded'));
  if (type === 'visualization-analyze') {
    const input = run.get('input') as {
      requirement: string;
      dataSource?: string;
      collections: string[];
      llmService: string;
      model: string;
    };
    const [started] = await service.app.db
      .getCollection(COLLECTION_NAME)
      .model.update(
        { buildPhase: 'analyzing', buildStartedAt: new Date(), buildWorkerId: service.app.name },
        { where: { id: target.id, buildRunId: run.id, status: 'building' } },
      );
    if (!started) throw new Error(service.t('Workflow request was canceled or superseded'));
    const summary = await introspect(service.app, {
      dataSource: input.dataSource || 'main',
      collections: input.collections,
    });
    signal.throwIfAborted();
    const analysis = await analyze(service.app, { ...input, summary, signal });
    signal.throwIfAborted();
    return { kind: type, summary, ...analysis };
  }
  const prior = previous as StageResult | null;
  const expected = type === 'visualization-validate' ? 'visualization-analyze' : 'visualization-validate';
  if (!prior || prior.kind !== expected || !prior.summary)
    throw new Error(service.t('Workflow stage input is invalid'));
  const spec = blockSpecSchema.parse(prior.spec);
  if (type === 'visualization-validate') {
    const validation = validate(spec, prior.summary);
    return {
      ...prior,
      kind: type,
      spec: validation.usedFallback ? buildFallbackSpec(prior.summary) : validation.spec,
      usedFallback: prior.usedFallback || validation.usedFallback,
      adjustments: validation.adjustments,
    };
  }
  const generated = generate(spec, prior.summary);
  if (generated.ok === false) throw new Error(service.t('Schema generation failed') + ': ' + generated.error);
  return { ...prior, kind: type, schema: generated.schema, usedFallback: prior.usedFallback || generated.usedFallback };
}

export async function commitStage(
  service: WorkflowService,
  type: string,
  run: Model,
  output: unknown,
  transaction: Transaction,
) {
  const result = output as StageResult;
  const target = await service.app.db.getRepository(COLLECTION_NAME).findOne({
    filter: { id: run.get('targetId'), buildRunId: run.id, status: 'building' },
    transaction,
    lock: true,
  });
  if (!target) return false;
  const complete = type === 'visualization-generate';
  await target.update(
    {
      buildPhase: complete ? 'completed' : type === 'visualization-validate' ? 'generating' : 'analyzing',
      status: complete ? 'completed' : 'building',
      buildHeartbeatAt: new Date(),
      usedFallback: result.usedFallback,
      ...(complete
        ? { blockSpec: result.spec, blockSchema: result.schema, adjustments: result.adjustments, errorMessage: null }
        : {}),
      buildLog: service.t(
        complete
          ? result.usedFallback
            ? 'Build completed using fallback'
            : 'Build completed in workflow'
          : 'Build running in workflow',
      ),
    },
    { transaction },
  );
  return true;
}

export async function syncTerminal(
  service: WorkflowService,
  run: Model,
  status: number,
  output: unknown,
  transaction: Transaction,
) {
  const error =
    status === EXECUTION_STATUS.RESOLVED
      ? service.t('Workflow completed without finishing the plugin request')
      : output && typeof output === 'object' && 'error' in output
        ? String(output.error)
        : service.t('Workflow execution failed or was canceled');
  await service.app.db
    .getCollection(COLLECTION_NAME)
    .model.update(
      { status: 'error', buildPhase: 'failed', errorMessage: error, buildLog: error },
      { where: { id: run.get('targetId'), buildRunId: run.id, status: 'building' }, transaction },
    );
}

export async function recoverLegacy(service: WorkflowService) {
  const builds = await service.app.db.getRepository(COLLECTION_NAME).find({ filter: { status: 'building' } });
  for (const build of builds) {
    const lock = await service.app.lockManager.tryAcquire('build-visualization:request:' + build.id, 10_000);
    await lock.runExclusive(async () => {
      await build.reload();
      if (build.get('status') !== 'building') return;
      const runId = build.get('buildRunId') || randomUUID();
      if (await service.app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: runId })) return;
      const flow = await service.requireFlow();
      await service.app.db.sequelize.transaction(
        { type: service.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
        async (transaction) => {
          await build.update({ buildRunId: runId, buildPhase: 'queued' }, { transaction });
          const input = Object.fromEntries(
            ['requirement', 'dataSource', 'collections', 'primaryCollection', 'llmService', 'model'].map((key) => [
              key,
              build.get(key),
            ]),
          );
          await service.enqueue(build.id, input, runId, transaction, flow);
        },
      );
    }, 60_000);
  }
}
