// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Model, Repository, Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { uid } from '@nocobase/utils';
import {
  assertTargetCollectionAccess,
  buildDefaultSystemPrompt,
  buildTemplateArtifact,
  extractCollectionInfo,
  parseTargetCollectionRef,
  PLUGIN_NAMESPACE,
} from '../flow-model-builder';
import type { FlowModelNode } from '../flow-model-builder';
import { cleanupUnusedGeneratedTemplate } from '../guards';

export const WORKER_JOB_BUILD_UI_TEMPLATE_PROCESS = 'build-ui-template:process';
const BUILD_TEMPLATE_QUEUE_CHANNEL = 'plugin-build-ui-template.build';
const BUILD_TEMPLATE_WORKER_ALIASES = [BUILD_TEMPLATE_QUEUE_CHANNEL];
export const BUILD_TEMPLATE_QUEUE_TIMEOUT_MS = 10 * 60 * 1000;
export const BUILD_TEMPLATE_STALE_HEARTBEAT_MS = 60 * 1000;
const BUILD_TEMPLATE_QUEUE_POLL_INTERVAL_MS = 5000;
const BUILD_TEMPLATE_HEARTBEAT_INTERVAL_MS = 10000;
const BUILD_TEMPLATE_QUEUE_WAKE_CHANNEL = 'plugin-build-ui-template.build.wake';
const ACTIVE_EXECUTION_PHASES = ['running', 'preparing', 'generating', 'saving'];

type BuildQueueMessage = {
  spaceId: string;
  runId: string;
  queuedAt?: string;
};

type BuildRunContext = {
  spaceId: string;
  runId: string;
  workerId: string;
};

interface QueueRuntimeState {
  workerId: string;
  pollTimer: ReturnType<typeof setInterval> | null;
  kickTimer: ReturnType<typeof setTimeout> | null;
  processing: boolean;
  wakeHandler: ((message?: BuildQueueMessage) => Promise<void>) | null;
}

interface PubSubManagerLike {
  publish?: (channel: string, payload: unknown, options?: { skipSelf?: boolean }) => Promise<void>;
  subscribe?: (channel: string, callback: (message?: BuildQueueMessage) => Promise<void>) => Promise<void>;
  unsubscribe?: (channel: string, callback: (message?: BuildQueueMessage) => Promise<void>) => Promise<void>;
}

interface ChatModelLike {
  invoke(messages: Array<SystemMessage | HumanMessage>): Promise<{ content: unknown }>;
}

interface AIPluginLike {
  aiManager?: {
    getLLMService(args: { llmService: string; model: string }): Promise<{
      provider: { chatModel: ChatModelLike };
    }>;
  };
}

interface FlowModelRepositoryLike {
  insertModel(model: FlowModelNode, options?: { transaction?: Transaction }): Promise<{ uid?: string } | null>;
}

const runtimeStates = new WeakMap<Application, QueueRuntimeState>();

function getRuntimeState(app: Application): QueueRuntimeState {
  let state = runtimeStates.get(app);
  if (!state) {
    state = {
      workerId: uid(),
      pollTimer: null,
      kickTimer: null,
      processing: false,
      wakeHandler: null,
    };
    runtimeStates.set(app, state);
  }
  return state;
}

function getPubSub(app: Application): PubSubManagerLike | undefined {
  return (app as unknown as { pubSubManager?: PubSubManagerLike }).pubSubManager;
}

export class StaleBuildRunError extends Error {
  constructor(spaceId: string, runId: string) {
    super(`Build run ${runId} for space ${spaceId} is no longer active`);
    this.name = 'StaleBuildRunError';
  }
}

export async function build(ctx: Context, next: Next): Promise<void> {
  const { filterByTk } = ctx.action.params as { filterByTk?: string | number };
  if (!filterByTk) {
    ctx.throw(400, ctx.t('spaceId is required', { ns: PLUGIN_NAMESPACE }));
  }

  const spaceRepo = ctx.db.getRepository('aiBuildUiTemplateSpaces');
  const space = await spaceRepo.findById(filterByTk);
  if (!space) {
    ctx.throw(404, ctx.t('Space not found', { ns: PLUGIN_NAMESPACE }));
  }

  if (space.get('status') === 'building') {
    ctx.throw(409, ctx.t('A build is already in progress for this space', { ns: PLUGIN_NAMESPACE }));
  }

  const llmService = space.get('llmService');
  const model = space.get('model');
  if (typeof llmService !== 'string' || !llmService.trim() || typeof model !== 'string' || !model.trim()) {
    ctx.throw(400, ctx.t('LLM Service and Model are required before building', { ns: PLUGIN_NAMESPACE }));
  }

  const targetCollection = space.get('targetCollection');
  if (targetCollection) {
    assertTargetCollectionAccess(ctx, targetCollection);
  }

  const runId = uid();
  const now = new Date();

  await spaceRepo.update({
    filterByTk,
    values: {
      status: 'building',
      buildPhase: 'queued',
      buildRunId: runId,
      buildQueuedAt: now,
      buildStartedAt: null,
      buildHeartbeatAt: null,
      buildWorkerId: null,
      buildLog: ctx.t('Build requested, queuing job...', { ns: PLUGIN_NAMESPACE }),
    },
    transaction: ctx.transaction,
  });

  ctx.body = {
    result: 'ok',
    runId,
  };

  await next();

  const app = ctx.app as Application;
  const wakeTimer = setTimeout(() => {
    enqueueLocalBuild(app, { spaceId: String(filterByTk), runId, queuedAt: now.toISOString() });
  }, 50);
  wakeTimer.unref?.();
}

function enqueueLocalBuild(app: Application, message: BuildQueueMessage): void {
  app.logger?.info?.(`[plugin-build-ui-template] Enqueued build ${message.runId} for space "${message.spaceId}"`);
  publishBuildQueueWake(app, message);
  if (isBuildTemplateWorker(app)) {
    scheduleBuildQueueTick(app, 0);
  }
}

export function isBuildTemplateWorker(app: Application): boolean {
  return app.serving(WORKER_JOB_BUILD_UI_TEMPLATE_PROCESS) || workerModeServesBuildTemplate();
}

function workerModeServesBuildTemplate(): boolean {
  const workerMode = process.env.WORKER_MODE || '';
  const workerModes = workerMode
    .split(',')
    .map((mode) => mode.trim())
    .filter(Boolean);

  return workerModes.some((mode) => {
    if (mode === '*' || mode === 'worker' || mode === 'task' || mode === WORKER_JOB_BUILD_UI_TEMPLATE_PROCESS) {
      return true;
    }
    return BUILD_TEMPLATE_WORKER_ALIASES.includes(mode);
  });
}

async function publishBuildQueueWake(app: Application, message?: BuildQueueMessage): Promise<void> {
  try {
    await getPubSub(app)?.publish?.(
      BUILD_TEMPLATE_QUEUE_WAKE_CHANNEL,
      { spaceId: message?.spaceId, runId: message?.runId },
      { skipSelf: !isBuildTemplateWorker(app) },
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    app.logger?.debug?.(`[plugin-build-ui-template] Wake publish skipped: ${detail}`);
  }
}

export function registerBuildTemplateQueue(app: Application): void {
  if (!isBuildTemplateWorker(app)) {
    app.logger?.debug?.('[plugin-build-ui-template] Queue processor disabled on non-worker node');
    return;
  }
  const state = getRuntimeState(app);
  if (state.wakeHandler) {
    return;
  }

  state.wakeHandler = async () => {
    scheduleBuildQueueTick(app, 0);
  };

  const subscription = getPubSub(app)?.subscribe?.(BUILD_TEMPLATE_QUEUE_WAKE_CHANNEL, state.wakeHandler);
  if (subscription) {
    subscription.catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      app.logger?.debug?.(`[plugin-build-ui-template] Wake subscribe skipped: ${detail}`);
    });
  }
}

export function startBuildTemplateQueue(app: Application): void {
  if (!isBuildTemplateWorker(app)) {
    return;
  }
  registerBuildTemplateQueue(app);
  const state = getRuntimeState(app);
  if (state.pollTimer) {
    return;
  }

  state.pollTimer = setInterval(() => scheduleBuildQueueTick(app, 0), BUILD_TEMPLATE_QUEUE_POLL_INTERVAL_MS);
  state.pollTimer.unref?.();
  scheduleBuildQueueTick(app, 250);
  app.logger?.info?.(
    `[plugin-build-ui-template] Queue processor started (interval ${BUILD_TEMPLATE_QUEUE_POLL_INTERVAL_MS}ms)`,
  );
}

export function unregisterBuildTemplateQueue(app: Application): void {
  const state = runtimeStates.get(app);
  if (!state) {
    return;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.kickTimer) {
    clearTimeout(state.kickTimer);
    state.kickTimer = null;
  }
  if (state.wakeHandler) {
    const handler = state.wakeHandler;
    state.wakeHandler = null;
    getPubSub(app)
      ?.unsubscribe?.(BUILD_TEMPLATE_QUEUE_WAKE_CHANNEL, handler)
      ?.catch(() => undefined);
  }
  state.processing = false;
}

function scheduleBuildQueueTick(app: Application, delayMs: number): void {
  const state = getRuntimeState(app);
  if (state.kickTimer) {
    return;
  }
  state.kickTimer = setTimeout(() => {
    state.kickTimer = null;
    runBuildQueueTick(app).catch((error: unknown) => {
      app.logger?.error?.('[plugin-build-ui-template] Queue tick failed', error);
    });
  }, delayMs);
  state.kickTimer.unref?.();
}

async function failTimedOutBuilds(spaceRepo: Repository): Promise<void> {
  const timeoutCutoff = new Date(Date.now() - BUILD_TEMPLATE_QUEUE_TIMEOUT_MS);
  const staleHeartbeatCutoff = new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS);

  const expiredRuns: Model[] = await spaceRepo.find({
    filter: {
      status: 'building',
      buildPhase: { $in: ACTIVE_EXECUTION_PHASES },
      buildStartedAt: { $lt: timeoutCutoff },
      $or: [{ buildHeartbeatAt: null }, { buildHeartbeatAt: { $lt: staleHeartbeatCutoff } }],
    },
  });

  for (const space of expiredRuns) {
    const spaceId = String(space.get('id'));
    const runId = space.get('buildRunId');
    await spaceRepo.update({
      filter: {
        id: spaceId,
        status: 'building',
        ...(typeof runId === 'string' && runId ? { buildRunId: runId } : {}),
      },
      values: {
        status: 'error',
        buildPhase: 'error',
        buildLog: 'Generation timed out after worker stopped responding.',
      },
    });
  }
}

export async function runBuildQueueTick(app: Application): Promise<void> {
  const state = getRuntimeState(app);
  if (state.processing) {
    return;
  }
  state.processing = true;

  try {
    const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
    if (!spaceRepo) {
      return;
    }

    await failTimedOutBuilds(spaceRepo);

    const queuedSpaces = await spaceRepo.find({
      filter: {
        status: 'building',
        buildPhase: 'queued',
      },
      sort: ['buildQueuedAt'],
      limit: 1,
    });

    if (!queuedSpaces || queuedSpaces.length === 0) {
      return;
    }

    const space = queuedSpaces[0];
    const run: BuildRunContext = {
      spaceId: String(space.get('id')),
      runId: String(space.get('buildRunId')),
      workerId: state.workerId,
    };

    const now = new Date();
    const [affectedCount] = await spaceRepo.model.update(
      {
        buildPhase: 'running',
        buildStartedAt: now,
        buildHeartbeatAt: now,
        buildWorkerId: run.workerId,
      },
      {
        where: {
          id: run.spaceId,
          status: 'building',
          buildPhase: 'queued',
          buildRunId: run.runId,
        },
      },
    );

    if (!affectedCount || affectedCount <= 0) {
      app.logger?.debug?.(`[plugin-build-ui-template] Run ${run.runId} was already claimed by another worker`);
      return;
    }

    const heartbeatTimer = setInterval(() => {
      spaceRepo
        .update({
          filter: { id: run.spaceId, buildRunId: run.runId, status: 'building' },
          values: { buildHeartbeatAt: new Date() },
        })
        .catch(() => undefined);
    }, BUILD_TEMPLATE_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    try {
      await executeBuild(app, run);
    } catch (err: unknown) {
      if (err instanceof StaleBuildRunError) {
        app.logger?.info?.(`[plugin-build-ui-template] Skipped stale build run ${run.runId}`);
        return;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      app.logger?.error?.(`[plugin-build-ui-template] Build ${run.runId} failed`, err);
      await spaceRepo
        .update({
          filter: { id: run.spaceId, buildRunId: run.runId },
          values: {
            status: 'error',
            buildPhase: 'error',
            buildLog: `Generation failed: ${errMessage}`,
          },
        })
        .catch(() => undefined);
    } finally {
      clearInterval(heartbeatTimer);
    }
  } finally {
    state.processing = false;
  }
}

export async function recoverInterruptedBuilds(app: Application): Promise<void> {
  if (!isBuildTemplateWorker(app)) {
    return;
  }

  const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
  if (!spaceRepo) {
    return;
  }

  await failTimedOutBuilds(spaceRepo);

  const staleCutoff = new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS);
  const interruptedSpaces: Model[] = await spaceRepo.find({
    filter: {
      status: 'building',
      buildPhase: { $in: ACTIVE_EXECUTION_PHASES },
      $or: [{ buildHeartbeatAt: null }, { buildHeartbeatAt: { $lt: staleCutoff } }],
    },
  });

  for (const space of interruptedSpaces) {
    const spaceId = String(space.get('id'));
    const runId = space.get('buildRunId');
    app.logger?.info?.(`[plugin-build-ui-template] Re-queuing interrupted build for space ${spaceId}`);
    await spaceRepo.update({
      filter: {
        id: spaceId,
        status: 'building',
        ...(typeof runId === 'string' && runId ? { buildRunId: runId } : {}),
      },
      values: {
        buildPhase: 'queued',
        buildQueuedAt: new Date(),
        buildHeartbeatAt: null,
        buildWorkerId: null,
        buildLog: 'Worker restarted, re-queuing build job...',
      },
    });
  }
}

async function assertRunStillActive(spaceRepo: Repository, run: BuildRunContext): Promise<Model> {
  const space = await spaceRepo.findById(run.spaceId);
  if (!space || space.get('status') !== 'building' || String(space.get('buildRunId') || '') !== run.runId) {
    throw new StaleBuildRunError(run.spaceId, run.runId);
  }
  return space;
}

export async function executeBuild(app: Application, run: BuildRunContext): Promise<void> {
  const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
  const space = await assertRunStillActive(spaceRepo, run);

  const rawValues = space.get() as Record<string, unknown>;
  const title = typeof rawValues.title === 'string' ? rawValues.title : '';
  const llmService = typeof rawValues.llmService === 'string' ? rawValues.llmService.trim() : '';
  const model = typeof rawValues.model === 'string' ? rawValues.model.trim() : '';
  const systemPrompt = typeof rawValues.systemPrompt === 'string' ? rawValues.systemPrompt.trim() : '';
  const promptRequirements =
    typeof rawValues.promptRequirements === 'string' ? rawValues.promptRequirements.trim() : '';
  const templateType: 'block' | 'popup' = rawValues.type === 'popup' ? 'popup' : 'block';
  const previousTemplateUid = typeof rawValues.templateUid === 'string' ? rawValues.templateUid.trim() : '';

  if (!llmService || !model) {
    throw new Error('LLM Service or model is missing in space settings');
  }

  await updateSpacePhase(app, run, 'preparing', 'Loading target collection metadata...');

  const parsedTarget = parseTargetCollectionRef(rawValues.targetCollection);
  const collectionInfo = parsedTarget
    ? extractCollectionInfo(app, parsedTarget.dataSourceKey, parsedTarget.collectionName)
    : null;
  if (parsedTarget && !collectionInfo) {
    throw new Error(`Collection "${parsedTarget.collectionName}" is unavailable or cannot be used for UI templates`);
  }

  await updateSpacePhase(app, run, 'generating', 'AI is generating UI flow models...');

  const aiPlugin = (app.pm.get('ai') || app.pm.get('@nocobase/plugin-ai')) as unknown as AIPluginLike | undefined;
  if (!aiPlugin?.aiManager) {
    throw new Error('Plugin AI is not available');
  }

  const serviceData = await aiPlugin.aiManager.getLLMService({ llmService, model });
  const provider = serviceData.provider;

  const messages: Array<SystemMessage | HumanMessage> = [new SystemMessage(systemPrompt || buildDefaultSystemPrompt())];

  let prompt = `Create a NocoBase v2 ${templateType === 'popup' ? 'Popup' : 'Block'} template`;
  if (collectionInfo) {
    prompt += ` for collection "${collectionInfo.collectionName}" (dataSource: "${collectionInfo.dataSourceKey}").`;
  } else {
    prompt += ' (standalone, no bound collection).';
  }
  prompt += `\nTemplate Title: ${title || 'Untitled Template'}`;
  prompt += `\nUser Requirements: ${promptRequirements || 'Create a clean, well-structured layout.'}`;

  if (collectionInfo && collectionInfo.fields.length > 0) {
    const fieldsLines = collectionInfo.fields
      .filter((f) => !f.isForeignKey)
      .map(
        (f) =>
          `- field: "${f.name}", type: "${f.type}", interface: "${f.interfaceName || f.type}", title: "${f.title}"`,
      )
      .join('\n');
    prompt += `\n\nAvailable Collection Fields:\n${fieldsLines}`;
  }

  messages.push(new HumanMessage(prompt));

  const response = await provider.chatModel.invoke(messages);
  const rawText = stripThink(toPlainText(response.content));

  await assertRunStillActive(spaceRepo, run);
  await updateSpacePhase(app, run, 'saving', 'Validating and storing NocoBase v2 FlowModel...');

  const cleanJsonText = stripFence(rawText);
  const jsonStart = cleanJsonText.indexOf('{');
  const jsonEnd = cleanJsonText.lastIndexOf('}');
  const jsonText = jsonStart >= 0 && jsonEnd > jsonStart ? cleanJsonText.slice(jsonStart, jsonEnd + 1) : cleanJsonText;

  let parsedOutput: unknown;
  try {
    parsedOutput = JSON.parse(jsonText);
  } catch {
    throw new Error(`Failed to parse AI output as JSON: ${rawText.slice(0, 300)}`);
  }

  const artifact = buildTemplateArtifact({
    parsedOutput,
    templateType,
    spaceTitle: title,
    promptRequirements,
    collection: collectionInfo,
    app,
  });

  const flowRepo = app.db.getRepository('flowModels') as unknown as FlowModelRepositoryLike | undefined;
  if (!flowRepo || typeof flowRepo.insertModel !== 'function') {
    throw new Error('FlowModelRepository or insertModel is not available. Ensure plugin-flow-engine is enabled.');
  }
  const templateRepo = app.db.getRepository('flowModelTemplates');
  if (!templateRepo) {
    throw new Error('flowModelTemplates repository is not available. Ensure plugin-ui-templates is enabled.');
  }

  await assertRunStillActive(spaceRepo, run);

  const tplUid = uid();
  let targetUid = artifact.model.uid;

  await app.db.sequelize.transaction(async (transaction: Transaction) => {
    const savedModel = await flowRepo.insertModel(artifact.model, { transaction });
    if (savedModel?.uid) {
      targetUid = savedModel.uid;
    }

    await templateRepo.create({
      values: {
        uid: tplUid,
        name: `${title || 'AI'} (${templateType === 'popup' ? 'Popup' : 'Block'})`,
        description: promptRequirements ? `AI-generated template: ${promptRequirements.slice(0, 160)}` : undefined,
        targetUid,
        useModel: artifact.templateMeta.useModel,
        type: artifact.templateMeta.type,
        dataSourceKey: artifact.templateMeta.dataSourceKey,
        collectionName: artifact.templateMeta.collectionName,
        filterByTk: artifact.templateMeta.filterByTk,
      },
      transaction,
    });

    const [updatedCount] = await spaceRepo.model.update(
      {
        status: 'completed',
        buildPhase: 'completed',
        templateUid: tplUid,
        buildHeartbeatAt: new Date(),
        buildLog: `Template generated successfully! Template UID: ${tplUid} (Target FlowModel UID: ${targetUid})`,
      },
      {
        where: {
          id: run.spaceId,
          status: 'building',
          buildRunId: run.runId,
        },
        transaction,
      },
    );

    if (!updatedCount || updatedCount <= 0) {
      throw new StaleBuildRunError(run.spaceId, run.runId);
    }
  });

  if (previousTemplateUid && previousTemplateUid !== tplUid) {
    await cleanupUnusedGeneratedTemplate({ db: app.db, app }, previousTemplateUid);
  }
}

async function updateSpacePhase(app: Application, run: BuildRunContext, phase: string, log: string): Promise<void> {
  const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
  await spaceRepo
    .update({
      filter: { id: run.spaceId, buildRunId: run.runId, status: 'building' },
      values: {
        buildPhase: phase,
        buildHeartbeatAt: new Date(),
        buildLog: log,
      },
    })
    .catch(() => undefined);
}

function toPlainText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') {
          return item;
        }
        if (item && typeof item === 'object') {
          const obj = item as { text?: unknown; content?: unknown };
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') {
    const obj = value as { text?: unknown; content?: unknown };
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.content === 'string') return obj.content;
    return JSON.stringify(value);
  }
  return String(value ?? '');
}

function stripThink(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

function stripFence(text: string): string {
  return text
    .replace(/^```(?:json|markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
}
