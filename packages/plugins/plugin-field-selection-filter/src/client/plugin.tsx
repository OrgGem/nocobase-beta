// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import type { FlowEngine } from '@nocobase/flow-engine';
import { registerFieldSelectionFilterFlows } from '../client-v2/plugin';
import { registerV1FieldSelectionFilter } from './v1ScopeIntegration';

export class PluginFieldSelectionFilterClient extends Plugin {
  declare flowEngine: FlowEngine;

  async load() {
    registerFieldSelectionFilterFlows(this.flowEngine);
    registerV1FieldSelectionFilter(
      this.app as unknown as Parameters<typeof registerV1FieldSelectionFilter>[0],
      this.schemaSettingsManager as unknown as Parameters<typeof registerV1FieldSelectionFilter>[1],
    );
  }
}

export default PluginFieldSelectionFilterClient;
