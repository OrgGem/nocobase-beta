/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import path from 'node:path';
import { Plugin } from '@nocobase/server';
import { ACL_SNIPPET, COLLECTIONS } from '../shared/constants';
import { createMigrationActions } from './actions/migration';
import { ClusterSyncService } from './services/ClusterSyncService';
import { MigrationBundleService } from './services/MigrationBundleService';
import { MigrationTransportManager } from './services/transports/MigrationTransportManager';
import { MigrationWorkflowService } from './services/workflow/MigrationWorkflowService';

export class PluginMigrationManagerServer extends Plugin {
  clusterSync!: ClusterSyncService;
  bundleService!: MigrationBundleService;
  transports!: MigrationTransportManager;
  workflowService!: MigrationWorkflowService;

  private onAfterStart?: () => Promise<void>;
  private onBeforeStop?: () => Promise<void>;

  async afterAdd() {
    this.clusterSync = new ClusterSyncService(this.app);
    this.bundleService = new MigrationBundleService(this.app, this.clusterSync);
    this.transports = new MigrationTransportManager(this.app);
    this.workflowService = new MigrationWorkflowService(this.app, this.bundleService, this.transports);
  }

  async beforeLoad() {
    await this.db.import({
      directory: path.resolve(__dirname, 'collections'),
    });
  }

  async load() {
    const actions = createMigrationActions(this);

    this.app.resourceManager.define({
      name: 'migration',
      actions,
    });

    this.app.acl.registerSnippet({
      name: ACL_SNIPPET,
      actions: ['migration:*', `${COLLECTIONS.profiles}:*`, `${COLLECTIONS.runs}:*`],
    });

    this.app.acl.allow('migration', '*', 'allowConfigure');
    this.app.acl.allow(COLLECTIONS.profiles, '*', 'allowConfigure');
    this.app.acl.allow(COLLECTIONS.runs, '*', 'allowConfigure');

    this.workflowService.registerInstructions();

    this.onAfterStart = async () => {
      await this.clusterSync.start();
      await this.workflowService.start();
    };
    this.onBeforeStop = async () => {
      await this.workflowService.stop();
      await this.clusterSync.stop();
    };

    this.app.on('afterStart', this.onAfterStart);
    this.app.on('beforeStop', this.onBeforeStop);
  }

  async afterDisable() {
    await this.workflowService?.stop();
    await this.clusterSync?.stop();
  }

  async remove() {
    if (this.onAfterStart) {
      this.app.off('afterStart', this.onAfterStart);
    }
    if (this.onBeforeStop) {
      this.app.off('beforeStop', this.onBeforeStop);
    }
  }
}

export default PluginMigrationManagerServer;
