/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'node:crypto';
import {
  abortExecution,
  EXECUTION_STATUS,
  Instruction,
  JOB_STATUS,
  type ExecutionModel,
  type FlowNodeModel,
  type IJob,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { isParameterName, NAMESPACE } from '../common';

interface CallConfig {
  workflowKey: string;
  inputs?: Record<string, unknown>;
}

export class CallWorkflowInstruction extends Instruction {
  private t(key: string, values?: Record<string, string | number>) {
    return this.workflow.app.i18n.t(key, { ns: NAMESPACE, ...values });
  }

  validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    if (typeof config.workflowKey !== 'string' || !config.workflowKey.trim()) {
      return { workflowKey: this.t('Select a child workflow.') };
    }
    const inputs = config.inputs;
    if (
      inputs !== undefined &&
      (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || !Object.keys(inputs).every(isParameterName))
    ) {
      return { inputs: this.t('Inputs must be an object with valid parameter names.') };
    }
    return null;
  }

  async run(node: FlowNodeModel, previous: unknown, processor: Processor): Promise<IJob> {
    const config = (node.config ?? {}) as CallConfig;
    const errors = this.validateConfig({ ...config });
    if (errors) return { status: JOB_STATUS.FAILED, result: { message: Object.values(errors)[0] } };

    const child = await this.workflow.db.getModel<WorkflowModel>('workflows').findOne({
      where: { key: config.workflowKey, current: true },
    });
    const meta = { workflowKey: config.workflowKey, childWorkflowId: child?.id };
    const fail = (message: string, childExecutionId?: number): IJob => ({
      status: JOB_STATUS.FAILED,
      result: { message },
      meta: { ...meta, childExecutionId },
    });
    if (!child?.enabled) return fail(this.t('The current child workflow is missing or disabled.'));
    const trigger = this.workflow.triggers.get(child.type);
    if (typeof trigger?.execute !== 'function' || !this.workflow.isWorkflowSync(child)) {
      return fail(this.t('The child must support synchronous on-demand execution.'));
    }

    const inputs = processor.getParsedValue(config.inputs ?? {}, node.id);
    const issues = trigger.validateContext?.(inputs, child);
    if (issues && Object.keys(issues).length) {
      return fail(this.t('Invalid trigger inputs: {{fields}}.', { fields: Object.keys(issues).join(', ') }));
    }

    const parent = processor.execution;
    const eventKey = randomUUID();
    let triggerError: unknown;
    let childProcessor: Processor | void | null = null;
    try {
      childProcessor = await this.workflow.execute(child, inputs, {
        eventKey,
        parentExecutionId: parent.id,
        stack: [...(parent.stack ?? []), parent.id],
        transaction: processor.getScopeTransaction(node) ?? processor.transaction ?? undefined,
        onTriggerFail: (_workflow, _context, _options, error) => {
          triggerError = error;
        },
      });
    } catch (error) {
      triggerError = error;
    }
    // A failed dispatcher acquire can return null after inserting a still-queued execution.
    const execution = childProcessor
      ? childProcessor.execution
      : await this.workflow.db.getModel<ExecutionModel>('executions').findOne({
          where: { eventKey, workflowId: child.id, parentExecutionId: parent.id },
        });
    if (execution && (execution.status == null || execution.status === EXECUTION_STATUS.STARTED)) {
      const aborted = await abortExecution(this.workflow, execution);
      if (!aborted && execution.status == null) {
        // A recovery worker can advance QUEUEING to STARTED between the lookup and the conditional abort.
        const claimed = await this.workflow.db.getModel<ExecutionModel>('executions').findByPk(execution.id);
        if (claimed?.status === EXECUTION_STATUS.STARTED) await abortExecution(this.workflow, claimed);
      }
      return fail(this.t('The synchronous child returned while still pending.'), execution.id);
    }
    if (!childProcessor || !execution) {
      return fail(
        triggerError instanceof Error
          ? this.t('Child workflow did not start: {{reason}}.', { reason: triggerError.message })
          : this.t('The child trigger did not start an execution.'),
        execution?.id,
      );
    }

    const childMeta = { ...meta, childExecutionId: execution.id };
    if (execution.status === EXECUTION_STATUS.RESOLVED) {
      return { status: JOB_STATUS.RESOLVED, result: execution.output ?? null, meta: childMeta };
    }
    return {
      status: execution.status,
      result: {
        message: this.t('Child execution {{id}} ended with status {{status}}.', {
          id: execution.id,
          status: execution.status,
        }),
      },
      meta: childMeta,
    };
  }
}
