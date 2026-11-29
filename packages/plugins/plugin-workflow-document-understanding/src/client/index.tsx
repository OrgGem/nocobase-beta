// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { DU_HITL_TASK_TYPE, duHitlTaskCollection } from '../common/hitl-task-collection';
import { duHitlTaskType, type V1TaskTypeOptions } from './HitlTasks';
import { registerInstructions, type DuWorkflowClientRegistry } from './instructions';

type V1DuWorkflowClient = DuWorkflowClientRegistry & {
  registerTaskType?: (key: string, option: V1TaskTypeOptions) => void;
};

export default class PluginWorkflowDocumentUnderstandingClient extends Plugin {
  async load() {
    const dataSource = this.app.dataSourceManager?.getDataSource?.('main');
    if (dataSource) {
      const registerCollections = () => {
        if (!dataSource.collectionManager.getCollection(duHitlTaskCollection.name)) {
          dataSource.collectionManager.addCollections([duHitlTaskCollection]);
        }
      };
      registerCollections();
      dataSource.addReloadCallback(registerCollections);
    }

    const workflow = this.app.pm.get<V1DuWorkflowClient>('workflow');
    if (workflow) {
      registerInstructions(workflow);
      workflow.registerTaskType?.(DU_HITL_TASK_TYPE, duHitlTaskType);
    }
  }
}
