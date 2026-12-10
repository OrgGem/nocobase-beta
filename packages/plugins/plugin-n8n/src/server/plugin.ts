/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { resolve } from 'path';
import { N8nApiClient } from './services/N8nApiClient';
import { N8nCollector } from './services/N8nCollector';
import { createWorkflowActions } from './actions/workflows';
import { createExecutionActions } from './actions/executions';
import { createVariableActions } from './actions/variables';
import { createCredentialActions } from './actions/credentials';
import { createMonitoringActions } from './actions/monitoring';
import { createProjectActions } from './actions/projects';
import { createTagActions } from './actions/tags';
import { createN8nTools } from './tools/n8n-tools';

export class PluginN8nServer extends Plugin {
  collector: N8nCollector;

  async resolveInstanceModel(instanceId?: number | string) {
    const repo = this.db.getRepository('n8nInstances');
    let instance;

    if (instanceId) {
      // An explicit instance must never fall back to another one: n8n execution IDs are sequential, so the same ID
      // on a different instance points at a different, real execution.
      instance = await repo.findOne({ filter: { id: instanceId, enabled: true } });
      if (!instance) {
        throw new Error(`n8n instance ${instanceId} not found or disabled.`);
      }
    }
    if (!instance) {
      instance = await repo.findOne({ filter: { isDefault: true, enabled: true } });
    }
    if (!instance) {
      instance = await repo.findOne({ filter: { enabled: true } });
    }
    if (!instance) {
      throw new Error('No n8n instance configured. Please add an n8n instance first.');
    }
    return instance;
  }

  async getApiClient(instanceId?: number | string): Promise<N8nApiClient> {
    const instance = await this.resolveInstanceModel(instanceId);

    // Prefer internalUrl for server-to-server calls, fall back to baseUrl
    const internalUrl = instance.get('internalUrl') as string;
    const baseUrl = instance.get('baseUrl') as string;
    const effectiveUrl = internalUrl || baseUrl;
    const apiKey = instance.get('apiKey') as string;

    if (!effectiveUrl || !apiKey) {
      throw new Error('n8n instance is missing baseUrl or apiKey.');
    }

    return new N8nApiClient(effectiveUrl, apiKey);
  }

  async getDefaultInstanceId(): Promise<number | null> {
    const repo = this.db.getRepository('n8nInstances');
    const instance = await repo.findOne({ filter: { isDefault: true, enabled: true } });
    return instance ? Number(instance.get('id')) : null;
  }

  async load() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });

    this.collector = new N8nCollector(this);

    // Register proxy resources — pass plugin ref via closure
    this.app.resourceManager.define({ name: 'n8nWorkflows', actions: createWorkflowActions(this) });
    this.app.resourceManager.define({ name: 'n8nExecutions', actions: createExecutionActions(this) });
    this.app.resourceManager.define({ name: 'n8nVariables', actions: createVariableActions(this) });
    this.app.resourceManager.define({ name: 'n8nCredentials', actions: createCredentialActions(this) });
    this.app.resourceManager.define({ name: 'n8nMonitoring', actions: createMonitoringActions(this) });
    this.app.resourceManager.define({ name: 'n8nProjects', actions: createProjectActions(this) });
    this.app.resourceManager.define({ name: 'n8nTags', actions: createTagActions(this) });

    // ACL
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: [
        'n8nInstances:*',
        'n8nAlertRules:*',
        'n8nAlertEvents:*',
        'n8nWorkflows:*',
        'n8nExecutions:*',
        'n8nVariables:*',
        'n8nCredentials:*',
        'n8nMonitoring:*',
        'n8nProjects:*',
        'n8nTags:*',
      ],
    });

    // Register AI tools (graceful)
    this.registerAITools();

    // Start the background collector after app started
    this.app.on('afterStart', () => {
      this.collector.start();
    });

    this.app.on('beforeStop', () => {
      this.collector.stop();
    });
  }

  private registerAITools() {
    try {
      const aiManager = (
        this.app as unknown as {
          aiManager?: { toolsManager?: { registerTools: (tools: unknown[]) => void } };
        }
      ).aiManager;
      if (!aiManager?.toolsManager) {
        this.app.logger.info('[plugin-n8n] plugin-ai not available, skipping AI tool registration.');
        return;
      }
      const tools = createN8nTools((instanceId) => this.getApiClient(instanceId));
      aiManager.toolsManager.registerTools(tools);
      this.app.logger.info('[plugin-n8n] AI tools registered successfully.');
    } catch (error) {
      this.app.logger.warn('[plugin-n8n] Failed to register AI tools:', error);
    }
  }

  async install() {}
}

export default PluginN8nServer;
