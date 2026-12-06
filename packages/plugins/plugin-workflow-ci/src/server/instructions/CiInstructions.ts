/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { Instruction, JOB_STATUS, type FlowNodeModel, type JobModel, type Processor } from '@nocobase/plugin-workflow';
import type { CiGateWorkflowService } from '../services/CiGateWorkflowService';

export type CiStageRole = 'dispatch' | 'triage' | 'feedback' | 'wait_approval' | 'promote';

function resolveGateRunId(node: FlowNodeModel, processor: Processor): number | null {
  const cfg = node.config && typeof node.config === 'object' ? (node.config as Record<string, unknown>) : {};
  const parsed =
    typeof processor.getParsedValue === 'function'
      ? (processor.getParsedValue(cfg, node.id) as Record<string, unknown>)
      : cfg;
  if (parsed?.gateRunId !== undefined && parsed?.gateRunId !== '') {
    const explicit = Number(parsed.gateRunId);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
  }

  const ctx = processor.execution.context;
  if (!ctx || typeof ctx !== 'object') return null;
  const data = (ctx as { data?: unknown }).data;
  if (typeof data === 'number' || typeof data === 'string') {
    const n = Number(data);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (data && typeof data === 'object') {
    const obj = data as { gateRunId?: unknown; id?: unknown };
    if (obj.gateRunId !== undefined) {
      const n = Number(obj.gateRunId);
      if (Number.isFinite(n) && n > 0) return n;
    }
    if (obj.id !== undefined) {
      const n = Number(obj.id);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

export class CiStageInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: CiGateWorkflowService,
    private readonly role: CiStageRole,
  ) {
    super(workflow);
  }

  private async executeInBackground(params: {
    gateRunId: number;
    workflowId: number;
    executionId: number;
    jobId: number;
    abort: { signal: AbortSignal; dispose: () => void };
  }): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    const { gateRunId, workflowId, executionId, jobId, abort } = params;
    try {
      if (this.role === 'dispatch') {
        const out = await this.service.runDispatchStage(gateRunId, {
          workflowId,
          executionId,
          jobId,
          signal: abort.signal,
        });
        if (!out.waitingTestRun) {
          await this.service.settleJobExclusively(jobId, JOB_STATUS.RESOLVED, out.payload);
        }
        return;
      }
      if (this.role === 'triage') {
        const payload = await this.service.runAiTriageStage(gateRunId);
        await this.service.settleJobExclusively(jobId, JOB_STATUS.RESOLVED, payload);
        return;
      }
      if (this.role === 'feedback') {
        const payload = await this.service.runPublishGitFeedbackStage(gateRunId);
        await this.service.settleJobExclusively(jobId, JOB_STATUS.RESOLVED, payload);
        return;
      }
      if (this.role === 'wait_approval') {
        const out = await this.service.runWaitApprovalStage(gateRunId, {
          workflowId,
          executionId,
          jobId,
        });
        if (!out.waitingApproval) {
          await this.service.settleJobExclusively(jobId, JOB_STATUS.RESOLVED, out.payload);
        }
        return;
      }
      const payload = await this.service.runPromoteDeployStage(gateRunId, abort.signal);
      await this.service.settleJobExclusively(jobId, JOB_STATUS.RESOLVED, payload);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.service.markGateRunFailed(gateRunId, msg);
      await this.service.settleJobExclusively(jobId, JOB_STATUS.FAILED, { gateRunId, error: msg });
    } finally {
      abort.dispose();
    }
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor) {
    const gateRunId = resolveGateRunId(node, processor);
    if (!gateRunId) {
      return {
        status: JOB_STATUS.ERROR,
        result: { error: 'Missing ciGateRuns id in workflow execution context' },
      };
    }

    const execMeta = {
      workflowId: Number(processor.execution.workflowId),
      executionId: Number(processor.execution.id),
    };

    if (processor.isInstructionSync(node)) {
      try {
        if (this.role === 'dispatch') {
          const out = await this.service.runDispatchStage(gateRunId, execMeta);
          return { status: JOB_STATUS.RESOLVED, result: out.payload };
        }
        if (this.role === 'triage') {
          return { status: JOB_STATUS.RESOLVED, result: await this.service.runAiTriageStage(gateRunId) };
        }
        if (this.role === 'feedback') {
          return { status: JOB_STATUS.RESOLVED, result: await this.service.runPublishGitFeedbackStage(gateRunId) };
        }
        if (this.role === 'wait_approval') {
          const out = await this.service.runWaitApprovalStage(gateRunId, execMeta);
          return { status: JOB_STATUS.RESOLVED, result: out.payload };
        }
        return { status: JOB_STATUS.RESOLVED, result: await this.service.runPromoteDeployStage(gateRunId) };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        await this.service.markGateRunFailed(gateRunId, msg);
        return { status: JOB_STATUS.FAILED, result: { gateRunId, error: msg } };
      }
    }

    const savedJob = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prevJob?.id ?? null,
      result: { gateRunId, role: this.role, state: 'running' },
    }) as { id: number };

    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }

    const backgroundPromise = this.executeInBackground({
      gateRunId,
      workflowId: execMeta.workflowId,
      executionId: execMeta.executionId,
      jobId: Number(savedJob.id),
      abort,
    });
    this.service.trackBackgroundTask(backgroundPromise);
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}
