// SPDX-License-Identifier: Apache-2.0

import path from 'path';
import type { Transaction } from 'sequelize';
import type { Model } from '@nocobase/database';
import { Plugin } from '@nocobase/server';
import { createTaskAction, pauseCloneAction, startCloneAction, validateAction } from './actions/clone';
import { DataClonerWorkflowService } from './services/DataClonerWorkflowService';

export const DATA_CLONER_ACL_SNIPPET = 'pm.plugin-data-cloner';
export const LEGACY_DATA_CLONER_ACL_SNIPPET = 'pm.data-cloner';

export class PluginDataClonerServer extends Plugin {
  workflowService!: DataClonerWorkflowService;

  private readonly handleAfterStart = async () => {
    await this.workflowService.startLifecycle();
  };

  private readonly handleBeforeStop = async () => {
    await this.workflowService.stopLifecycle();
  };

  private readonly handleAfterDestroyTask = async (model: Model, options?: { transaction?: Transaction }) => {
    const taskId = Number(model.get('id'));
    if (Number.isInteger(taskId) && taskId > 0) {
      await this.db.getRepository('clone_task_tables').destroy({
        filter: { task_id: taskId },
        transaction: options?.transaction,
      });
      await this.db.getRepository('clone_task_runs').destroy({
        filter: { task_id: taskId },
        transaction: options?.transaction,
      });
    }
  };

  async afterAdd() {}

  async beforeLoad() {
    this.workflowService = new DataClonerWorkflowService(this.app);

    this.db.addMigrations({
      namespace: this.name,
      directory: path.resolve(__dirname, 'migrations'),
      context: {
        plugin: this,
      },
    });

    this.db.import({
      directory: path.resolve(__dirname, 'collections'),
    });

    this.db.on('clone_tasks.afterDestroy', this.handleAfterDestroyTask);
  }

  async load() {
    this.workflowService.registerInstruction();

    this.app.resource({
      name: 'dataCloner',
      actions: {
        validate: validateAction,
        createTask: createTaskAction,
        start: startCloneAction,
        pause: pauseCloneAction,
      },
    });

    const allowedActions = [
      'dataCloner:*',
      'clone_tasks:*',
      'clone_task_tables:*',
      'clone_task_runs:*',
      'dataSources:list',
    ];
    this.app.acl.registerSnippet({
      name: DATA_CLONER_ACL_SNIPPET,
      actions: allowedActions,
    });
    this.app.acl.registerSnippet({
      name: LEGACY_DATA_CLONER_ACL_SNIPPET,
      actions: allowedActions,
    });

    this.app.on('afterStart', this.handleAfterStart);
    (this.handleBeforeStop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener?.('beforeStop', this.handleBeforeStop);
  }

  async install() {}

  async afterEnable() {}

  async beforeDisable() {
    await this.cleanupListeners();
  }

  async afterDisable() {
    await this.cleanupListeners();
  }

  async remove() {
    await this.cleanupListeners();
  }

  private async cleanupListeners() {
    this.app.off?.('afterStart', this.handleAfterStart);
    this.app.removeListener?.('afterStart', this.handleAfterStart);
    this.app.off?.('beforeStop', this.handleBeforeStop);
    this.app.removeListener?.('beforeStop', this.handleBeforeStop);
    this.db.off?.('clone_tasks.afterDestroy', this.handleAfterDestroyTask);
    this.db.removeListener?.('clone_tasks.afterDestroy', this.handleAfterDestroyTask);
    await this.workflowService?.stopLifecycle();
  }
}

export default PluginDataClonerServer;
