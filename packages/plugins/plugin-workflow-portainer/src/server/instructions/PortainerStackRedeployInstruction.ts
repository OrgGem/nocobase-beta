/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import Joi from 'joi';
import { Instruction, JOB_STATUS, type FlowNodeModel, type JobModel, type Processor } from '@nocobase/plugin-workflow';
import { buildEffectiveStackEnv, normalizeGitReference } from '../../shared/env';
import type { PortainerContainerSummary, PortainerStackRedeployConfig } from '../../shared/types';
import {
  assertPositiveInt,
  clampTimeoutMs,
  deploymentCooldownSeconds,
  PortainerApiError,
  summarizeContainersHealth,
  toStackDetail,
  type RawPortainerStack,
} from '../services/PortainerClient';
import {
  formatFailureResult,
  redactLogText,
  resolvePortainerInstance,
  runPortainerWorkflowTask,
  sanitizePortainerInput,
  type PortainerLogFn,
  type ResolvedPortainerInstance,
} from './helpers';

const numOrVar = Joi.alternatives().try(Joi.number(), Joi.string().allow(''), Joi.allow(null));

function resolveGitAuthPayload(stack: RawPortainerStack, instance: ResolvedPortainerInstance) {
  const stackAuth = stack.GitConfig?.Authentication;
  const stackCredId = Number(stackAuth?.GitCredentialID ?? 0);
  const effectiveCredId = stackCredId > 0 ? stackCredId : instance.gitCredentialId;

  if (effectiveCredId && effectiveCredId > 0) {
    return {
      repositoryAuthentication: true,
      repositoryGitCredentialID: effectiveCredId,
      ...(stackAuth?.Username ? { repositoryUsername: String(stackAuth.Username) } : {}),
    };
  }

  if (instance.gitAccessToken) {
    return {
      repositoryAuthentication: true,
      repositoryUsername: String(stackAuth?.Username || instance.gitUsername || 'oauth2'),
      repositoryPassword: instance.gitAccessToken,
    };
  }

  if (stackAuth?.Username) {
    return {
      repositoryAuthentication: true,
      repositoryUsername: String(stackAuth.Username),
    };
  }

  return {
    repositoryAuthentication: false,
  };
}

export async function executePortainerRedeploy(
  app: Parameters<typeof resolvePortainerInstance>[0],
  config: PortainerStackRedeployConfig,
  signal?: AbortSignal,
  appendLog?: PortainerLogFn,
  waitForCooldown?: (retryAfterSec: number) => Promise<void>,
) {
  const startedAt = new Date();
  const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
  const instance = await resolvePortainerInstance(app, config.instanceId ?? null);
  const timeoutMs = clampTimeoutMs(config.timeoutMs, instance.defaultTimeoutMs);
  const mode = config.mode === 'webhook' ? 'webhook' : 'stack';
  appendLog?.(
    'INSTANCE',
    `Resolved Portainer instance #${instance.id} "${instance.name}" (${instance.baseUrl}) mode=${mode} timeoutMs=${timeoutMs}`,
  );

  if (mode === 'webhook') {
    const cleanTag = config.webhookTag ? String(config.webhookTag).trim() : null;
    appendLog?.('WEBHOOK', `Triggering stack webhook${cleanTag ? ` tag=${cleanTag}` : ''}`);
    await instance.client.triggerWebhook(config.webhookId ?? '', config.webhookTag, { timeoutMs, signal });
    const finishedAt = new Date();
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    appendLog?.('COMPLETED', `Webhook triggered successfully in ${durationMs}ms`);
    return {
      ok: true,
      instanceId: instance.id,
      instanceName: instance.name,
      endpointId: null,
      stackId: null,
      stackName: null,
      stackType: 'webhook' as const,
      stackStatus: 1,
      gitReference: null,
      webhookTag: cleanTag,
      appliedEnv: {},
      appliedEnvCount: 0,
      runningCount: 0,
      totalCount: 0,
      healthy: true,
      containers: [] as PortainerContainerSummary[],
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
      _input: inputSummary,
      _outputSummary: { mode: 'webhook', webhookTag: cleanTag, healthy: true },
      _meta: {
        phase: 'completed',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs,
      },
    };
  }

  const stackId = assertPositiveInt(config.stackId ?? undefined, 'Stack ID');
  const rawStack = await instance.client.getRawStack(stackId, signal);
  const stackDetail = toStackDetail(rawStack);

  const hasExplicitEndpoint =
    config.endpointId !== null && typeof config.endpointId !== 'undefined' && String(config.endpointId).trim() !== '';
  const endpointId = hasExplicitEndpoint
    ? assertPositiveInt(config.endpointId ?? undefined, 'Environment (Endpoint) ID')
    : assertPositiveInt(rawStack.EndpointId, 'Stack Endpoint ID');

  const { env, maskedEnv } = buildEffectiveStackEnv({
    existingEnv: stackDetail.env,
    strategy: config.envStrategy ?? 'merge',
    dynamicEnv: config.dynamicEnv,
    envText: config.envText,
    envPairs: config.envPairs,
  });

  const prune = Boolean(config.prune);
  const repullImage = Boolean(config.repullImage);
  let submit: () => Promise<RawPortainerStack>;
  let gitReferenceUsed: string | null = null;

  if (stackDetail.isGitStack) {
    const reference = normalizeGitReference(config.gitReference, stackDetail.gitReference);
    gitReferenceUsed = reference;
    const gitAuth = resolveGitAuthPayload(rawStack, instance);
    appendLog?.(
      'REDEPLOY_GIT',
      `Redeploying Git stack "${stackDetail.name}" (#${stackId}) on endpoint #${endpointId} ref=${
        gitReferenceUsed ?? 'default'
      } repull=${repullImage} prune=${prune} envCount=${env.length}`,
    );
    submit = () =>
      instance.client.redeployGitStack(
        stackId,
        endpointId,
        {
          env,
          prune,
          repullImage,
          repositoryReferenceName: reference,
          ...gitAuth,
        },
        { timeoutMs, signal },
      );
  } else {
    const stackFileContent = await instance.client.getStackFile(stackId, signal);
    if (!stackFileContent.trim()) {
      throw new PortainerApiError('Portainer stack file content is empty; cannot update non-Git stack', {
        code: 'EMPTY_STACK_FILE',
      });
    }
    appendLog?.(
      'UPDATE_COMPOSE',
      `Updating Compose stack "${stackDetail.name}" (#${stackId}) on endpoint #${endpointId} repull=${repullImage} prune=${prune} envCount=${env.length}`,
    );
    submit = () =>
      instance.client.updateComposeStack(
        stackId,
        endpointId,
        {
          stackFileContent,
          env,
          prune,
          repullImage,
        },
        { timeoutMs, signal },
      );
  }

  const seenDeployMessages = new Set<string>();
  const onPoll = (polled: RawPortainerStack) => {
    const entries = Array.isArray(polled?.DeploymentStatus) ? polled.DeploymentStatus : [];
    const latest = entries[entries.length - 1];
    if (latest?.Message) {
      const key = `${latest.Time ?? 0}:${latest.Status ?? 0}:${latest.Message}`;
      if (!seenDeployMessages.has(key)) {
        seenDeployMessages.add(key);
        appendLog?.('DEPLOYING', `Portainer stack #${stackId}: ${latest.Message}`);
      }
    }
  };

  // Only the runtime pipeline supplies a wait callback. Replay the same stack payload and image tag.
  let updatedStack: RawPortainerStack;
  for (;;) {
    let submitted = false;
    try {
      const initial = await submit();
      submitted = true;
      updatedStack = await instance.client.waitForStackSettlement(stackId, initial, { timeoutMs, signal, onPoll });
      break;
    } catch (error) {
      const seconds = deploymentCooldownSeconds(error, submitted);
      if (!waitForCooldown || seconds === undefined || signal?.aborted) throw error;
      await waitForCooldown(seconds);
    }
  }
  const stackStatus = Number(updatedStack?.Status ?? rawStack.Status ?? 1);
  const stackName = String(updatedStack?.Name ?? rawStack.Name ?? '');
  appendLog?.('SETTLED', `Stack "${stackName}" (#${stackId}) settled with status=${stackStatus}`);

  let containers: PortainerContainerSummary[] = [];
  let containerInspectionError: string | null = null;
  try {
    containers = await instance.client.listStackContainers(endpointId, stackName, signal);
  } catch (err) {
    containers = [];
    containerInspectionError = err instanceof Error ? err.message : String(err);
    appendLog?.('WARN', `Failed to list containers for stack "${stackName}": ${containerInspectionError}`);
  }
  const health = summarizeContainersHealth(containers);
  const healthy = containerInspectionError ? false : containers.length > 0 ? health.healthy : stackStatus === 1;

  if (containers.length > 0) {
    appendLog?.(
      'CONTAINERS',
      `Inspected ${health.totalCount} container(s): running=${health.runningCount}/${
        health.totalCount
      } healthy=${healthy} [${containers.map((c) => `${c.name}:${c.state}`).join(', ')}]`,
    );
    if (!healthy) {
      for (const failing of containers.filter((c) => c.state !== 'running' || c.healthy === false).slice(0, 2)) {
        const tail = await instance.client.getContainerLogs(endpointId, failing.id, 25, signal).catch(() => '');
        const cleaned = redactLogText(tail.trim()).slice(-1200);
        if (cleaned) {
          appendLog?.('CONTAINER_LOG', `Log tail for ${failing.name || failing.id} (${failing.state}):\n${cleaned}`);
        }
      }
    }
  }

  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());

  return {
    ok: true,
    instanceId: instance.id,
    instanceName: instance.name,
    endpointId,
    stackId,
    stackName,
    stackType: stackDetail.isGitStack ? ('git' as const) : ('compose' as const),
    stackStatus,
    gitReference: gitReferenceUsed,
    appliedEnv: maskedEnv,
    appliedEnvCount: env.length,
    runningCount: health.runningCount,
    totalCount: health.totalCount,
    healthy,
    containers,
    // Only a Compose stack (type 2) is guaranteed to expose its containers under the compose project label.
    composeProject: stackDetail.type === 2,
    ...(containerInspectionError ? { containerInspectionError } : {}),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs,
    _input: inputSummary,
    _outputSummary: {
      stackId,
      stackName,
      endpointId,
      stackType: stackDetail.isGitStack ? 'git' : 'compose',
      gitReference: gitReferenceUsed,
      appliedEnvCount: env.length,
      runningCount: health.runningCount,
      totalCount: health.totalCount,
      healthy,
      ...(containerInspectionError ? { containerInspectionError } : {}),
    },
    _meta: {
      phase: 'completed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    },
  };
}

function buildRedeployFallbackFields(config: PortainerStackRedeployConfig) {
  return {
    instanceId: config.instanceId != null && String(config.instanceId).trim() !== '' ? Number(config.instanceId) : null,
    instanceName: null,
    endpointId: config.endpointId != null && String(config.endpointId).trim() !== '' ? Number(config.endpointId) : null,
    stackId: config.stackId != null && String(config.stackId).trim() !== '' ? Number(config.stackId) : null,
    stackName: null,
    stackType: config.mode === 'webhook' ? 'webhook' : null,
    stackStatus: null,
    gitReference: config.gitReference ?? null,
    appliedEnv: {},
    appliedEnvCount: 0,
    runningCount: 0,
    totalCount: 0,
    healthy: false,
    containers: [],
  };
}

export class PortainerStackRedeployInstruction extends Instruction {
  configSchema = Joi.object({
    instanceId: numOrVar,
    mode: Joi.string().valid('stack', 'webhook').default('stack'),
    endpointId: numOrVar,
    stackId: numOrVar,
    webhookId: Joi.string().allow('', null),
    webhookTag: Joi.string().allow('', null),
    gitReference: Joi.string().allow('', null),
    repullImage: Joi.boolean().default(false),
    prune: Joi.boolean().default(false),
    envStrategy: Joi.string().valid('merge', 'replace').default('merge'),
    dynamicEnv: Joi.any(),
    envText: Joi.string().allow('', null),
    envPairs: Joi.array().items(
      Joi.object({
        name: Joi.string().allow('', null),
        value: Joi.any(),
        secret: Joi.boolean(),
      }).unknown(true),
    ),
    timeoutMs: numOrVar,
    ignoreFail: Joi.boolean().default(false),
  }).unknown(true);

  async run(node: FlowNodeModel, prevJob: JobModel, processor: Processor, options?: { signal?: AbortSignal }) {
    const config = processor.getParsedValue(node.config ?? {}, node.id) as PortainerStackRedeployConfig;
    const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
    return runPortainerWorkflowTask({
      workflow: this.workflow,
      node,
      prevJob,
      processor,
      ignoreFail: config.ignoreFail,
      signal: options?.signal,
      inputSummary,
      fallbackFields: buildRedeployFallbackFields(config),
      execute: (signal, appendLog) => executePortainerRedeploy(this.workflow.app, config, signal, appendLog),
    });
  }

  async resume(node: FlowNodeModel, job: JobModel) {
    const config = (node.config ?? {}) as PortainerStackRedeployConfig;
    if (config.ignoreFail) {
      job.set('status', JOB_STATUS.RESOLVED);
    }
    return job;
  }

  async test(config: PortainerStackRedeployConfig) {
    const startedAt = new Date();
    const logs: string[] = [];
    const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
    const appendLog: PortainerLogFn = (stage, message) => {
      logs.push(`${new Date().toISOString()} [${stage}] ${redactLogText(message)}`);
    };
    try {
      const result = await executePortainerRedeploy(this.workflow.app, config, undefined, appendLog);
      return {
        status: JOB_STATUS.RESOLVED,
        result,
        log: logs.join('\n'),
      };
    } catch (error) {
      appendLog('ERROR', error instanceof Error ? error.message : String(error));
      return {
        status: config.ignoreFail ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
        result: formatFailureResult(error, startedAt, {
          input: inputSummary,
          fallbackFields: buildRedeployFallbackFields(config),
        }),
        log: logs.join('\n'),
      };
    }
  }
}

export default PortainerStackRedeployInstruction;
