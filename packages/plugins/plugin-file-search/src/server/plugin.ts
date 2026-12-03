// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import { resolve } from 'path';
import { createActions } from './actions';
import { registerFileSearchAiTool } from './ai-tools';
import { WorkflowService } from './workflow';
import { RUNS_COLLECTION } from '../shared/workflow';

export class PluginFileSearchServer extends Plugin {
  workflowService!: WorkflowService;

  async afterAdd() {}

  async beforeLoad() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
  }

  async load() {
    this.workflowService = new WorkflowService(this.app);
    this.workflowService.load();
    const actions = createActions(this);

    this.app.resourceManager.registerActionHandlers({
      'fileSearchSettings:get': actions.settings.get,
      'fileSearchSettings:save': actions.settings.save,
      'fileSearchSettings:healthCheck': actions.settings.healthCheck,
      'fileSearch:indexFile': actions.fileSearch.indexFile,
      'fileSearch:scanSources': actions.fileSearch.scanSources,
      'fileSearch:reindexDocument': actions.fileSearch.reindexDocument,
      'fileSearch:retryJob': actions.fileSearch.retryJob,
      'fileSearch:cancelJob': actions.fileSearch.cancelJob,
      'fileSearch:search': actions.fileSearch.search,
      'fileSearch:overview': actions.fileSearch.overview,
    });
    this.app.resourceManager.define({ name: 'fileSearch' });

    this.app.acl.registerSnippet({
      name: `pm.${this.name}.manage`,
      actions: [
        'fileSearchSettings:*',
        'fileSearchDocuments:*',
        'fileSearchReferences:*',
        'fileSearchJobs:*',
        'fileSearch:indexFile',
        'fileSearch:scanSources',
        'fileSearch:reindexDocument',
        'fileSearch:retryJob',
        'fileSearch:cancelJob',
        'fileSearch:overview',
      ],
    });

    this.app.acl.registerSnippet({
      name: `pm.${this.name}.search`,
      actions: ['fileSearch:search'],
    });

    this.app.acl.allow('fileSearch', 'search', 'loggedIn');
    this.app.acl.allow('fileSearchSettings', ['get', 'healthCheck'], 'loggedIn');

    registerFileSearchAiTool(this.app, actions.fileSearch.search);

    this.app.on('afterStart', () => this.workflowService.start());
    this.app.on('beforeStop', () => this.workflowService.stop());
    this.app.on('beforeDestroy', () => this.workflowService.stop());
  }

  async install() {
    await this.ensureSchema();
  }

  async upgrade() {
    await this.ensureSchema();
  }

  async afterEnable() {}

  async beforeDisable() {
    await this.workflowService?.stop();
  }

  async afterDisable() {
    await this.workflowService?.stop();
  }

  async remove() {
    await this.workflowService?.stop();
  }

  private async ensureSchema() {
    for (const name of [
      'fileSearchSettings',
      'fileSearchDocuments',
      'fileSearchReferences',
      'fileSearchJobs',
      RUNS_COLLECTION,
    ]) {
      const collection = this.db.getCollection(name);
      if (collection) {
        await collection.model.sync();
      }
    }
  }
}

export default PluginFileSearchServer;
