/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { resolve } from 'node:path';
import type { Model } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { Plugin } from '@nocobase/server';
import {
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  SECRET_MASK,
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_ACL_SNIPPET,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANT_MIGRATION_STATES_COLLECTION,
  TEST_TENANTS_COLLECTION,
  WORKFLOW_INSTRUCTION_TYPE,
  WORKFLOW_STAGE_INSTRUCTIONS,
} from '../shared/constants';
import { assertIsolatedTestSchemaName, assertValidPgIdentifier } from '../shared/diff';
import { createTenantExternalResourceMiddleware, createTestManagerResourceActions } from './actions/test-manager';
import { assertSafeTargetUrl, E2ERunnerService } from './services/E2ERunnerService';
import { registerDatasetEdits, unregisterDatasetEdits } from './services/dataset-baseline';
import { TenantSchemaService } from './services/TenantSchemaService';
import {
  TestManagerStageInstruction,
  TestManagerSubmitResultsInstruction,
  TestWorkflowService,
} from './services/TestWorkflowService';

function maskCallbackTokenInPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) return payload.map(maskCallbackTokenInPayload);
  const obj = payload as Record<string, unknown>;
  if (typeof obj.toJSON === 'function') {
    return maskCallbackTokenInPayload((obj as { toJSON: () => unknown }).toJSON());
  }
  const clone: Record<string, unknown> = { ...obj };
  if (typeof clone.callbackToken === 'string' && clone.callbackToken.length > 0) {
    clone.callbackToken = SECRET_MASK;
  }
  if (Array.isArray(clone.data)) {
    clone.data = clone.data.map(maskCallbackTokenInPayload);
  } else if (clone.data && typeof clone.data === 'object') {
    clone.data = maskCallbackTokenInPayload(clone.data);
  }
  if (Array.isArray(clone.rows)) {
    clone.rows = clone.rows.map(maskCallbackTokenInPayload);
  }
  return clone;
}

export class PluginTestManagerServer extends Plugin {
  public tenantSchemaService!: TenantSchemaService;
  public e2eRunnerService!: E2ERunnerService;
  public workflowService!: TestWorkflowService;

  private handlePortainerRunSaved = (
    model: Model,
    options?: { transaction?: { afterCommit?: (fn: () => void) => void } },
  ) => {
    const dispatchAfterCommit = () => {
      this.workflowService?.handlePortainerPipelineRunAfterSave(model).catch((error) => {
        this.app.logger?.warn?.('[plugin-test-manager] Failed to auto-trigger test run from Portainer deploy', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    };

    if (typeof options?.transaction?.afterCommit === 'function') {
      options.transaction.afterCommit(dispatchAfterCommit);
      return;
    }
    dispatchAfterCommit();
  };

  private handleAfterStart = async () => {
    await this.workflowService?.start();
  };

  private handleStop = async () => {
    await this.workflowService?.stop();
  };

  private handleDestroy = async () => {
    unregisterDatasetEdits(this.db);
    this.db.off(`${PORTAINER_PIPELINE_RUNS_COLLECTION}.afterSave`, this.handlePortainerRunSaved);
    this.app.off?.('afterStart', this.handleAfterStart);
    this.app.off?.('beforeStop', this.handleStop);
    this.app.off?.('beforeDestroy', this.handleDestroy);
    await this.workflowService?.stop();
  };

  async beforeLoad() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });

    this.db.addMigrations({
      namespace: this.name,
      directory: resolve(__dirname, 'migrations'),
      context: { plugin: this },
    });

    this.db.on(`${TEST_TENANTS_COLLECTION}.beforeSave`, async (model: Model) => {
      if (model.changed('key') && model.get('key')) {
        model.set('key', assertValidPgIdentifier(String(model.get('key')), 'tenant key'));
      }
      if (model.changed('postgresSchema') && model.get('postgresSchema')) {
        model.set('postgresSchema', assertIsolatedTestSchemaName(String(model.get('postgresSchema'))));
      }
      if (
        model.changed('targetBaseUrl') &&
        typeof model.get('targetBaseUrl') === 'string' &&
        String(model.get('targetBaseUrl')).trim()
      ) {
        assertSafeTargetUrl(String(model.get('targetBaseUrl')));
      }
      if (
        model.changed('runnerWebhookUrl') &&
        typeof model.get('runnerWebhookUrl') === 'string' &&
        String(model.get('runnerWebhookUrl')).trim()
      ) {
        assertSafeTargetUrl(String(model.get('runnerWebhookUrl')));
      }
      if (model.changed('callbackToken')) {
        const rawVal = model.get('callbackToken');
        if (rawVal === SECRET_MASK) {
          model.set('callbackToken', model.previous('callbackToken'));
        } else if (typeof rawVal === 'string' && rawVal.trim()) {
          const encryptor = (this.app as unknown as { aesEncryptor?: { encrypt(v: string): Promise<string> | string } })
            .aesEncryptor;
          if (encryptor) {
            model.set('callbackToken', await encryptor.encrypt(rawVal.trim()));
          }
        }
      }
    });

    registerDatasetEdits(this.db);
    this.db.on(`${TEST_SUITES_COLLECTION}.beforeSave`, async (model: Model) => {
      if (
        model.changed('runnerWebhookUrl') &&
        typeof model.get('runnerWebhookUrl') === 'string' &&
        String(model.get('runnerWebhookUrl')).trim()
      ) {
        assertSafeTargetUrl(String(model.get('runnerWebhookUrl')));
      }
    });
  }

  async load() {
    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowPlugin
      | undefined;

    this.tenantSchemaService = new TenantSchemaService(this.app);
    this.e2eRunnerService = new E2ERunnerService(this.app);
    this.workflowService = new TestWorkflowService(this.app, workflow, this.tenantSchemaService, this.e2eRunnerService);

    if (workflow?.registerInstruction) {
      workflow.registerInstruction(
        WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv,
        new TestManagerStageInstruction(workflow, this.workflowService, 'prepare'),
      );
      workflow.registerInstruction(
        WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases,
        new TestManagerStageInstruction(workflow, this.workflowService, 'dispatch'),
      );
      workflow.registerInstruction(
        WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff,
        new TestManagerStageInstruction(workflow, this.workflowService, 'evaluate'),
      );
      workflow.registerInstruction(
        WORKFLOW_STAGE_INSTRUCTIONS.submitResults,
        new TestManagerSubmitResultsInstruction(workflow, this.workflowService),
      );
      // Keep v0.1 single-node instruction registered for backward compatibility with older revisions
      workflow.registerInstruction(
        WORKFLOW_INSTRUCTION_TYPE,
        new TestManagerStageInstruction(workflow, this.workflowService, 'legacy_all'),
      );
    }

    this.app.resourceManager.define({
      name: TEST_MANAGER_RESOURCE,
      actions: createTestManagerResourceActions(this.app, () => this.workflowService),
    });

    this.app.resourceManager.use(createTenantExternalResourceMiddleware(this.app, () => this.workflowService));

    this.app.resourceManager.use(async (ctx, next) => {
      await next();
      if (ctx.action?.resourceName === TEST_TENANTS_COLLECTION && ctx.body) {
        ctx.body = maskCallbackTokenInPayload(ctx.body);
      }
    });

    // Register plugin settings ACL snippet for administrators / QA managers
    this.app.acl.registerSnippet({
      name: TEST_MANAGER_ACL_SNIPPET,
      actions: [
        `${TEST_TENANTS_COLLECTION}:*`,
        `${TEST_TENANT_MIGRATION_STATES_COLLECTION}:*`,
        `${TEST_SUITES_COLLECTION}:*`,
        `${TEST_DATASETS_COLLECTION}:*`,
        `${TEST_DATASET_REVISIONS_COLLECTION}:*`,
        `${TEST_CASES_COLLECTION}:*`,
        `${TEST_RUNS_COLLECTION}:*`,
        `${TEST_CASE_RESULTS_COLLECTION}:*`,
        `${TEST_MANAGER_RESOURCE}:*`,
      ],
    });

    // Allow logged-in team members to invoke tenant-guarded operational & reporting endpoints
    const teamEndpoints = [
      'listAccessibleTenants',
      'listIntegrationsMeta',
      'resetAndSeedTenant',
      'previewRun',
      'triggerRun',
      'rerunFailed',
      'cancelRun',
      'getPipelineMonitor',
      'getReportOverview',
      'listRunCaseResults',
      'acceptBaseline',
      'approveRunBaselines',
      'saveTriageSummary',
      'listPostgresSources',
      'initTenantSchema',
      'auditTenantStore',
      'initRunnerWorkflow',
    ];
    for (const actionName of teamEndpoints) {
      this.app.acl.allow(TEST_MANAGER_RESOURCE, actionName, 'loggedIn');
    }

    // Allow external CI/containers/webhooks to pull run manifest & push results authenticated via callbackToken
    this.app.acl.allow(TEST_MANAGER_RESOURCE, 'getRunManifest', 'public');
    this.app.acl.allow(TEST_MANAGER_RESOURCE, 'ingestResults', 'public');

    // Auto-trigger E2E / Smoke runs whenever a linked Portainer Git Pipeline deployment succeeds
    this.db.on(`${PORTAINER_PIPELINE_RUNS_COLLECTION}.afterSave`, this.handlePortainerRunSaved);

    this.app.on?.('afterStart', this.handleAfterStart);
    if (typeof this.app.prependListener === 'function') {
      (this.handleStop as { _reinitializable?: boolean })._reinitializable = true;
      this.app.prependListener('beforeStop', this.handleStop);
    } else {
      this.app.on?.('beforeStop', this.handleStop);
    }
    this.app.on?.('beforeDestroy', this.handleDestroy);
  }

  async beforeDisable() {
    await this.handleDestroy();
  }
}

export default PluginTestManagerServer;
