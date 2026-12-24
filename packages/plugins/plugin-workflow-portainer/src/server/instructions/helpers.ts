/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  JOB_STATUS,
  type FlowNodeModel,
  type IJob,
  type JobModel,
  type Processor,
} from '@nocobase/plugin-workflow';
import type Application from '@nocobase/server';
import { DEFAULT_TIMEOUT_MS, PORTAINER_INSTANCES_COLLECTION, SECRET_MASK } from '../../shared/constants';
import { isLikelySensitiveKey, parseDynamicEnvWithSecrets } from '../../shared/env';
import type { ID } from '../../shared/types';
import { clampTimeoutMs, PortainerApiError, PortainerClient } from '../services/PortainerClient';

export interface ResolvedPortainerInstance {
  id: number;
  name: string;
  baseUrl: string;
  apiKey: string;
  gitUsername?: string;
  gitAccessToken?: string;
  gitCredentialId?: number;
  allowInsecureTls: boolean;
  defaultTimeoutMs: number;
  client: PortainerClient;
}

export async function decryptIfNeeded(app: Application, value: unknown): Promise<string> {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return '';
  }
  const decryptor = (app as unknown as { aesEncryptor?: { decrypt(v: string): Promise<string> | string } })
    .aesEncryptor;
  if (!decryptor) {
    return raw;
  }
  try {
    return await decryptor.decrypt(raw);
  } catch {
    return raw;
  }
}

export async function resolvePortainerInstance(
  app: Application,
  instanceId?: ID | null,
): Promise<ResolvedPortainerInstance> {
  const repo = app.db.getRepository(PORTAINER_INSTANCES_COLLECTION);
  if (!repo) {
    throw new PortainerApiError('Portainer instances collection is not initialized', { code: 'NO_COLLECTION' });
  }

  let record: Model | null = null;
  const trimmedId = instanceId !== null && typeof instanceId !== 'undefined' ? String(instanceId).trim() : '';

  if (trimmedId) {
    const numericId = Number(trimmedId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      throw new PortainerApiError(`Invalid Portainer instance ID "${trimmedId}"`, { code: 'INVALID_INSTANCE' });
    }
    record = await repo.findOne({ filter: { id: numericId, enabled: true } });
    if (!record) {
      throw new PortainerApiError(`Portainer instance #${numericId} was not found or is disabled`, {
        code: 'INSTANCE_NOT_FOUND',
      });
    }
  } else {
    record = await repo.findOne({ filter: { isDefault: true, enabled: true } });
    if (!record) {
      record = await repo.findOne({ filter: { enabled: true }, sort: ['id'] });
    }
    if (!record) {
      throw new PortainerApiError('No enabled Portainer instance is configured', { code: 'NO_INSTANCE' });
    }
  }

  const baseUrl = String(record.get('baseUrl') ?? '').trim();
  const apiKey = await decryptIfNeeded(app, record.get('apiKey'));
  const gitAccessToken = await decryptIfNeeded(app, record.get('gitAccessToken'));
  const gitUsername = String(record.get('gitUsername') ?? '').trim() || undefined;
  const rawCredId = Number(record.get('gitCredentialId') ?? 0);
  const gitCredentialId = Number.isSafeInteger(rawCredId) && rawCredId > 0 ? rawCredId : undefined;
  const allowInsecureTls = Boolean(record.get('allowInsecureTls'));
  const defaultTimeoutMs = clampTimeoutMs(Number(record.get('defaultTimeoutMs') ?? DEFAULT_TIMEOUT_MS));

  const client = new PortainerClient({
    baseUrl,
    apiKey,
    allowInsecureTls,
    timeoutMs: defaultTimeoutMs,
  });

  return {
    id: Number(record.get('id')),
    name: String(record.get('name') ?? ''),
    baseUrl,
    apiKey,
    gitUsername,
    gitAccessToken: gitAccessToken || undefined,
    gitCredentialId,
    allowInsecureTls,
    defaultTimeoutMs,
    client,
  };
}

function maskWebhookId(raw?: unknown): string | null {
  const token = String(raw ?? '').trim();
  if (!token) return null;
  if (token.length <= 8) return SECRET_MASK;
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

function maskDynamicEnv(input: unknown): unknown {
  try {
    const { pairs, secretNames } = parseDynamicEnvWithSecrets(input);
    return Object.fromEntries(
      pairs.map(({ name, value }) => [name, secretNames.has(name) || isLikelySensitiveKey(name) ? SECRET_MASK : value]),
    );
  } catch {
    return SECRET_MASK;
  }
}

export function sanitizePortainerInput(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [
    'instanceId',
    'mode',
    'action',
    'endpointId',
    'stackId',
    'webhookTag',
    'gitReference',
    'repullImage',
    'prune',
    'envStrategy',
    'timeoutMs',
    'ignoreFail',
  ]) {
    if (typeof config[key] !== 'undefined') {
      out[key] = config[key];
    }
  }
  if (config.webhookId) {
    out.webhookId = maskWebhookId(config.webhookId);
  }
  if (Array.isArray(config.envPairs) && config.envPairs.length > 0) {
    out.envPairs = config.envPairs.map((pair) => {
      if (!pair || typeof pair !== 'object') return pair;
      const rec = pair as { name?: unknown; value?: unknown; secret?: unknown };
      const name = String(rec.name ?? '');
      const masked = Boolean(rec.secret) || isLikelySensitiveKey(name);
      return { name, value: masked ? SECRET_MASK : rec.value, secret: masked };
    });
  }
  if (typeof config.envText === 'string' && config.envText.trim()) {
    out.hasEnvText = true;
  }
  if (config.dynamicEnv) {
    out.dynamicEnv = maskDynamicEnv(config.dynamicEnv);
  }
  return out;
}

export function redactLogText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(
      /\b(ptr_[A-Za-z0-9_-]{6,}|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|glpat-[A-Za-z0-9_-]{8,})\b/g,
      '[REDACTED]',
    )
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,&"']+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@');
}

export interface FailureFormatContext {
  input?: Record<string, unknown>;
  fallbackFields?: Record<string, unknown>;
  stage?: string;
}

export function formatFailureResult(error: unknown, startedAt: Date, context?: FailureFormatContext) {
  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorCode = error instanceof PortainerApiError ? error.code ?? 'PORTAINER_ERROR' : 'EXECUTION_ERROR';
  const httpStatus = error instanceof PortainerApiError ? error.status ?? null : null;
  const stage =
    (error instanceof Error && 'stage' in error && typeof (error as { stage?: unknown }).stage === 'string'
      ? String((error as { stage?: unknown }).stage)
      : undefined) ??
    context?.stage ??
    'executing';

  return {
    ...(context?.fallbackFields ?? {}),
    ok: false,
    errorMessage,
    errorCode,
    httpStatus,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs,
    ...(context?.input ? { _input: context.input } : {}),
    _meta: {
      phase: 'failed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    },
    _error: {
      code: errorCode,
      stage,
      message: redactLogText(errorMessage),
      httpStatus,
    },
  };
}

function resolveFailureJobStatus(ignoreFail: boolean | undefined, error: unknown): number {
  if (ignoreFail) {
    return JOB_STATUS.RESOLVED;
  }
  if (error instanceof PortainerApiError && error.code === 'ECONNABORTED') {
    return JOB_STATUS.ABORTED;
  }
  return JOB_STATUS.FAILED;
}

export type PortainerLogFn = (stage: string, message: string) => void;

/**
 * Shared sync/async workflow execution bridge modeled after NocoBase's native RequestInstruction.
 */
export async function runPortainerWorkflowTask<TResult extends Record<string, unknown>>(params: {
  workflow: WorkflowPlugin;
  node: FlowNodeModel;
  prevJob: JobModel;
  processor: Processor;
  ignoreFail?: boolean;
  signal?: AbortSignal;
  inputSummary?: Record<string, unknown>;
  fallbackFields?: Record<string, unknown>;
  execute: (signal: AbortSignal | undefined, appendLog: PortainerLogFn) => Promise<TResult>;
}) {
  const { workflow, node, prevJob, processor, ignoreFail, inputSummary, fallbackFields, execute } = params;
  const startedAt = new Date();
  const sync = processor.isInstructionSync(node);
  const logs: string[] = [
    `${startedAt.toISOString()} [START] Node #${node.id} (${node.type}) ${
      inputSummary ? JSON.stringify(inputSummary) : ''
    }`.trim(),
  ];
  const appendLog: PortainerLogFn = (stage, message) => {
    logs.push(`${new Date().toISOString()} [${stage}] ${redactLogText(message)}`);
  };

  if (sync) {
    try {
      const result = await execute(params.signal, appendLog);
      return {
        status: JOB_STATUS.RESOLVED,
        result,
        log: logs.join('\n'),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      appendLog('ERROR', msg);
      return {
        status: resolveFailureJobStatus(ignoreFail, error),
        result: formatFailureResult(error, startedAt, { input: inputSummary, fallbackFields }),
        log: logs.join('\n'),
      };
    }
  }

  const savedJob = processor.saveJob({
    status: JOB_STATUS.PENDING,
    nodeId: node.id,
    nodeKey: node.key,
    upstreamId: prevJob?.id ?? null,
    result: {
      ...(inputSummary ? { _input: inputSummary } : {}),
      _meta: { phase: 'running', startedAt: startedAt.toISOString() },
    },
    log: logs.join('\n'),
  });
  const jobId = savedJob.id;

  await processor.exit();
  const abortHandle = processor.createBackgroundAbortHandle();
  const jobDone: IJob = { status: JOB_STATUS.PENDING };

  const settle = async () => {
    try {
      const result = await execute(abortHandle.signal, appendLog);
      jobDone.status = JOB_STATUS.RESOLVED;
      jobDone.result = result;
      jobDone.log = logs.join('\n');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      appendLog('ERROR', msg);
      processor.logger.error(`[plugin-workflow-portainer] node (#${node.id}) execution failed: ${msg}`);
      jobDone.status = abortHandle.signal.aborted ? JOB_STATUS.ABORTED : resolveFailureJobStatus(ignoreFail, error);
      jobDone.result = formatFailureResult(error, startedAt, { input: inputSummary, fallbackFields });
      jobDone.log = logs.join('\n');
    } finally {
      abortHandle.dispose();
      const job = (await workflow.app.db.getRepository('jobs').findOne({
        filterByTk: jobId,
      })) as JobModel | null;
      if (job) {
        const execution = await job.getExecution();
        const aborted = await workflow.abortExecutionIfExpired(execution);
        if (!aborted) {
          await execution.reload();
          await job.reload();
        }
        if (!aborted && execution.status === EXECUTION_STATUS.STARTED && job.status === JOB_STATUS.PENDING) {
          job.set(jobDone);
          await workflow.resume(job);
        }
      }
    }
  };

  settle().catch((caught) => {
    processor.logger.error(
      `[plugin-workflow-portainer] async job settle failed (#${node.id}): ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    );
  });
}
