/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Instruction, JOB_STATUS, type FlowNodeModel, type Processor } from '@nocobase/plugin-workflow';
import { NS, record } from '../shared/protocol';
import { executeRemote } from './runner-client';

export default class SandboxInstruction extends Instruction {
  async run(node: FlowNodeModel, _previous: unknown, processor: Processor, options?: { signal?: AbortSignal }) {
    const config = record(node.config);
    const args: unknown = processor.getParsedValue(config.arguments ?? [], node.id);
    const input: Record<string, unknown> = Object.create(null);
    try {
      if (!Array.isArray(args) || args.length > 100) throw new Error('Invalid sandbox input');
      for (const arg of args) {
        const { name, value } = record(arg);
        if (typeof name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name) || Object.hasOwn(input, name))
          throw new Error('Invalid sandbox input');
        input[name] = value;
      }
      const result = await executeRemote(
        config.language,
        { code: config.code, input, timeoutMs: config.timeoutMs ?? 30_000 },
        { url: process.env.AI_SANDBOX_RUNNER_URL, token: process.env.AI_SANDBOX_RUNNER_TOKEN },
        options?.signal,
      );
      return { status: result.ok ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR, result };
    } catch (error) {
      // Do not include the runner URL, token or request contents in workflow errors.
      processor.logger.error('AI sandbox workflow execution failed', {
        nodeId: node.id,
        reason: error instanceof Error ? error.name : 'Error',
      });
      return {
        status: JOB_STATUS.ERROR,
        result: { ok: false, error: this.workflow.app.i18n.t('Sandbox workflow execution failed', { ns: NS }) },
      };
    }
  }
}
