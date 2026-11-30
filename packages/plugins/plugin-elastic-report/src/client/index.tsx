/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import { ElasticFilterBarBlockModel } from '../client-v2/models/ElasticFilterBarBlockModel';
import { ElasticReportBlockModel } from '../client-v2/models/ElasticReportBlockModel';
import type { WorkflowClientRegistry } from '../client-v2/workflow/instructions';

export class PluginElasticReportLegacyClient extends Plugin {
  async load() {
    this.flowEngine?.registerModels?.({
      ElasticReportBlockModel,
      ElasticFilterBarBlockModel,
    });

    const workflow = (
      this.app as unknown as {
        pm?: { get?: (name: string) => WorkflowClientRegistry | undefined };
      }
    ).pm?.get?.('workflow');
    if (workflow && typeof workflow.registerInstruction === 'function') {
      const { registerLegacyWorkflowInstructions } = await import('./workflow-instructions');
      registerLegacyWorkflowInstructions(workflow);
    }
  }
}

export default PluginElasticReportLegacyClient;
