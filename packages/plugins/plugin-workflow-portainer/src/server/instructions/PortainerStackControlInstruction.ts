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
import { buildEffectiveStackEnv } from '../../shared/env';
import type { PortainerContainerSummary, PortainerStackControlConfig, StackControlAction } from '../../shared/types';
import { assertPositiveInt, summarizeContainersHealth, toStackDetail } from '../services/PortainerClient';
import {
  formatFailureResult,
  redactLogText,
  resolvePortainerInstance,
  runPortainerWorkflowTask,
  sanitizePortainerInput,
  type PortainerLogFn,
} from './helpers';

const numOrVar = Joi.alternatives().try(Joi.number(), Joi.string().allow(''), Joi.allow(null));

export async function executePortainerControl(
  app: Parameters<typeof resolvePortainerInstance>[0],
  config: PortainerStackControlConfig,
  signal?: AbortSignal,
  appendLog?: PortainerLogFn,
) {
  const startedAt = new Date();
  const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
  const instance = await resolvePortainerInstance(app, config.instanceId ?? null);
  const stackId = assertPositiveInt(config.stackId ?? undefined, 'Stack ID');
  const action: StackControlAction = config.action === 'start' || config.action === 'stop' ? config.action : 'inspect';
  appendLog?.(
    'INSTANCE',
    `Resolved Portainer instance #${instance.id} "${instance.name}" (${instance.baseUrl}) action=${action} stackId=${stackId}`,
  );

  let rawStack = await instance.client.getRawStack(stackId, signal);
  const hasExplicitEndpoint =
    config.endpointId !== null && typeof config.endpointId !== 'undefined' && String(config.endpointId).trim() !== '';
  const endpointId = hasExplicitEndpoint
    ? assertPositiveInt(config.endpointId ?? undefined, 'Environment (Endpoint) ID')
    : assertPositiveInt(rawStack.EndpointId, 'Stack Endpoint ID');

  if (action === 'start') {
    appendLog?.('START_STACK', `Starting stack #${stackId} on endpoint #${endpointId}`);
    rawStack = await instance.client.startStack(stackId, endpointId, signal);
    rawStack = await instance.client.waitForStackSettlement(stackId, rawStack, {
      timeoutMs: config.timeoutMs ? Number(config.timeoutMs) : instance.defaultTimeoutMs,
      signal,
    });
  } else if (action === 'stop') {
    appendLog?.('STOP_STACK', `Stopping stack #${stackId} on endpoint #${endpointId}`);
    rawStack = await instance.client.stopStack(stackId, endpointId, signal);
    rawStack = await instance.client.waitForStackSettlement(stackId, rawStack, {
      timeoutMs: config.timeoutMs ? Number(config.timeoutMs) : instance.defaultTimeoutMs,
      signal,
    });
  }

  const detail = toStackDetail(rawStack);
  const { maskedEnv } = buildEffectiveStackEnv({
    existingEnv: detail.env,
    strategy: 'merge',
  });

  let containers: PortainerContainerSummary[] = [];
  let containerInspectionError: string | null = null;
  try {
    containers = await instance.client.listStackContainers(endpointId, detail.name, signal);
  } catch (err) {
    containers = [];
    containerInspectionError = err instanceof Error ? err.message : String(err);
    appendLog?.('WARN', `Failed to list containers for stack "${detail.name}": ${containerInspectionError}`);
  }

  const summary = summarizeContainersHealth(containers);
  const stackStatus = Number(rawStack.Status ?? detail.status ?? 1);
  const healthy = containerInspectionError
    ? false
    : action === 'stop'
      ? summary.runningCount === 0
      : containers.length > 0
        ? summary.healthy
        : stackStatus === 1;

  appendLog?.(
    'STATUS',
    `Stack "${detail.name}" (#${stackId}) status=${stackStatus} running=${summary.runningCount}/${summary.totalCount} healthy=${healthy}`,
  );

  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
  return {
    ok: true,
    action,
    instanceId: instance.id,
    instanceName: instance.name,
    endpointId,
    stackId,
    stackName: detail.name,
    stackType: detail.isGitStack ? ('git' as const) : ('compose' as const),
    stackStatus,
    gitReference: detail.gitReference ?? null,
    healthy,
    runningCount: summary.runningCount,
    totalCount: summary.totalCount,
    containers,
    ...(containerInspectionError ? { containerInspectionError } : {}),
    currentEnv: maskedEnv,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs,
    _input: inputSummary,
    _outputSummary: {
      action,
      stackId,
      stackName: detail.name,
      endpointId,
      stackStatus,
      healthy,
      runningCount: summary.runningCount,
      totalCount: summary.totalCount,
    },
    _meta: {
      phase: 'completed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    },
  };
}

function buildControlFallbackFields(config: PortainerStackControlConfig) {
  const action: StackControlAction = config.action === 'start' || config.action === 'stop' ? config.action : 'inspect';
  return {
    action,
    instanceId: config.instanceId != null && String(config.instanceId).trim() !== '' ? Number(config.instanceId) : null,
    instanceName: null,
    endpointId: config.endpointId != null && String(config.endpointId).trim() !== '' ? Number(config.endpointId) : null,
    stackId: config.stackId != null && String(config.stackId).trim() !== '' ? Number(config.stackId) : null,
    stackName: null,
    stackType: null,
    stackStatus: null,
    gitReference: null,
    healthy: false,
    runningCount: 0,
    totalCount: 0,
    containers: [],
    currentEnv: {},
  };
}

export class PortainerStackControlInstruction extends Instruction {
  configSchema = Joi.object({
    instanceId: numOrVar,
    endpointId: numOrVar,
    stackId: numOrVar,
    action: Joi.string().valid('inspect', 'start', 'stop').default('inspect'),
    timeoutMs: numOrVar,
    ignoreFail: Joi.boolean().default(false),
  }).unknown(true);

  async run(node: FlowNodeModel, prevJob: JobModel, processor: Processor, options?: { signal?: AbortSignal }) {
    const config = processor.getParsedValue(node.config ?? {}, node.id) as PortainerStackControlConfig;
    const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
    return runPortainerWorkflowTask({
      workflow: this.workflow,
      node,
      prevJob,
      processor,
      ignoreFail: config.ignoreFail,
      signal: options?.signal,
      inputSummary,
      fallbackFields: buildControlFallbackFields(config),
      execute: (signal, appendLog) => executePortainerControl(this.workflow.app, config, signal, appendLog),
    });
  }

  async resume(node: FlowNodeModel, job: JobModel) {
    const config = (node.config ?? {}) as PortainerStackControlConfig;
    if (config.ignoreFail) {
      job.set('status', JOB_STATUS.RESOLVED);
    }
    return job;
  }

  async test(config: PortainerStackControlConfig) {
    const startedAt = new Date();
    const logs: string[] = [];
    const inputSummary = sanitizePortainerInput((config ?? {}) as Record<string, unknown>);
    const appendLog: PortainerLogFn = (stage, message) => {
      logs.push(`${new Date().toISOString()} [${stage}] ${redactLogText(message)}`);
    };
    try {
      const result = await executePortainerControl(this.workflow.app, config, undefined, appendLog);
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
          fallbackFields: buildControlFallbackFields(config),
        }),
        log: logs.join('\n'),
      };
    }
  }
}

export default PortainerStackControlInstruction;
