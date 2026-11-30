/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Instruction, JOB_STATUS, type FlowNodeModel, type IJob, type Processor } from '@nocobase/plugin-workflow';
import { executeWorkflowCrypto, WorkflowCryptoError } from './services/workflow-crypto';

export class CryptoToolkitInstruction extends Instruction {
  async run(node: FlowNodeModel, _previous: unknown, processor: Processor): Promise<IJob> {
    try {
      return await this.test({
        ...node.config,
        input: processor.getParsedValue(node.config.input, node.id),
        keyRef: processor.getParsedValue(node.config.keyRef, node.id),
      });
    } catch {
      return this.failure('Could not resolve crypto workflow variables.');
    }
  }

  async test(config: Record<string, unknown>): Promise<IJob> {
    try {
      return { status: JOB_STATUS.RESOLVED, result: await executeWorkflowCrypto(this.workflow.app, config) };
    } catch (error) {
      return this.failure(error instanceof WorkflowCryptoError ? error.message : 'Crypto operation failed.');
    }
  }

  private failure(message: string): IJob {
    return {
      status: JOB_STATUS.ERROR,
      result: { error: this.workflow.app.i18n.t(message, { ns: 'plugin-crypto-toolkit' }) },
    };
  }
}
