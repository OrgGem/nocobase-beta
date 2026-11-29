// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Model, Repository, Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { uid } from '@nocobase/utils';
import {
  BUILD_UI_TEMPLATE_RUNS_COLLECTION,
  BUILD_UI_TEMPLATE_SPACES_COLLECTION,
  PLUGIN_NAMESPACE,
} from '../../shared/constants';
import {
  assertTargetCollectionAccess,
  buildDefaultSystemPrompt,
  buildTemplateArtifact,
  extractCollectionInfo,
  parseTargetCollectionRef,
} from '../flow-model-builder';
import type { FlowModelNode } from '../flow-model-builder';
import { cleanupUnusedGeneratedTemplate } from '../guards';
import type { BuildUiTemplateWorkflowService } from '../services/BuildUiTemplateWorkflowService';

export const BUILD_TEMPLATE_QUEUE_TIMEOUT_MS = 10 * 60 * 1000;
export const BUILD_TEMPLATE_STALE_HEARTBEAT_MS = 60 * 1000;
export const BUILD_TEMPLATE_HEARTBEAT_INTERVAL_MS = 10 * 1000;

export interface BuildRunContext {
  spaceId: string;
  runId: string;
  workerId: string;
}

export interface BuildExecutionOutcome {
  spaceId: string;
  runId: string;
  templateUid: string;
  targetUid: string;
}

interface ChatModelLike {
  invoke(
    messages: Array<SystemMessage | HumanMessage>,
    options?: { signal?: AbortSignal },
  ): Promise<{ content: unknown }>;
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

interface PluginWithWorkflowService {
  workflowService?: BuildUiTemplateWorkflowService;
}

export class StaleBuildRunError extends Error {
  constructor(spaceId: string, runId: string) {
    super(`Build run ${runId} for space ${spaceId} is no longer active`);
    this.name = 'StaleBuildRunError';
  }
}

export class BuildUiTemplateHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'BuildUiTemplateHttpError';
  }
}

function resolveWorkflowService(app: Application): BuildUiTemplateWorkflowService | undefined {
  const plugin = (app.pm.get('plugin-build-ui-template') || app.pm.get('build-ui-template')) as
    | PluginWithWorkflowService
    | undefined;
  return plugin?.workflowService;
}

export async function build(ctx: Context, next: Next): Promise<void> {
  const { filterByTk } = ctx.action.params as { filterByTk?: string | number };
  if (!filterByTk) {
    ctx.throw(400, ctx.t('spaceId is required', { ns: PLUGIN_NAMESPACE }));
  }

  const spaceRepo = ctx.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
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

  const workflowService = resolveWorkflowService(ctx.app as Application);
  if (!workflowService) {
    ctx.throw(503, ctx.t('Managed Build UI Template workflow is unavailable or disabled', { ns: PLUGIN_NAMESPACE }));
    return;
  }

  try {
    const queued = await workflowService.enqueueRun(String(filterByTk), {
      queuedLog: ctx.t('Build requested, queuing job...', { ns: PLUGIN_NAMESPACE }),
    });
    ctx.body = {
      result: 'ok',
      mode: 'workflow',
      runId: queued.runId,
      workflowId: queued.workflowId,
    };
  } catch (error) {
    if (error instanceof BuildUiTemplateHttpError) {
      ctx.throw(error.status, ctx.t(error.message, { ns: PLUGIN_NAMESPACE }));
    }
    throw error;
  }

  await next();
}

async function assertRunStillActive(spaceRepo: Repository, run: BuildRunContext): Promise<Model> {
  const space = await spaceRepo.findById(run.spaceId);
  if (!space || space.get('status') !== 'building' || String(space.get('buildRunId') || '') !== run.runId) {
    throw new StaleBuildRunError(run.spaceId, run.runId);
  }
  return space;
}

export async function executeBuild(
  app: Application,
  run: BuildRunContext,
  signal?: AbortSignal,
): Promise<BuildExecutionOutcome> {
  signal?.throwIfAborted();
  const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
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

  signal?.throwIfAborted();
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

  const response = signal
    ? await provider.chatModel.invoke(messages, { signal })
    : await provider.chatModel.invoke(messages);
  signal?.throwIfAborted();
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

  signal?.throwIfAborted();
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

    const runsCollection = app.db.getCollection(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
    if (runsCollection) {
      await runsCollection.model.update(
        {
          state: 'completed',
          templateUid: tplUid,
          error: null,
        },
        {
          where: {
            id: run.runId,
          },
          transaction,
        },
      );
    }
  });

  if (previousTemplateUid && previousTemplateUid !== tplUid) {
    await cleanupUnusedGeneratedTemplate({ db: app.db, app }, previousTemplateUid);
  }

  return {
    spaceId: run.spaceId,
    runId: run.runId,
    templateUid: tplUid,
    targetUid,
  };
}

async function updateSpacePhase(app: Application, run: BuildRunContext, phase: string, log: string): Promise<void> {
  const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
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
