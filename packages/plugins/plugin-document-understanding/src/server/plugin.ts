// SPDX-License-Identifier: Apache-2.0

import { EXECUTION_STATUS } from '@nocobase/plugin-workflow';
import type { Model, Transaction } from '@nocobase/database';
import { Plugin } from '@nocobase/server';
import { DU_RUNTIME_ACTIONS, DU_RUNTIME_SNIPPET_PREFIX } from './services/DuAccessService';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { resolve } from 'path';
import { DocumentUnderstandingService } from './services/DocumentUnderstandingService';
import { defineActions } from './actions';
import { defineWorkspaceActions } from './workspace-actions';
import { createDynamicPipelineToolsProvider } from './tools/document-understanding-tool';
import { seedDugateEndpoints } from './dugate-seed';
import { createDuDisableBodyParserMiddleware, createDuGatewayRouter } from './routes/du-gateway-router';
import {
  cancelUserWorkflowNodesByExecution,
  DocumentUnderstandingWorkflowInstruction,
  reconcileUserWorkflowNodes,
} from './workflow/DocumentUnderstandingInstruction';

type DynamicToolsProvider = ReturnType<typeof createDynamicPipelineToolsProvider>;

interface AiManagerLike {
  toolsManager?: {
    registerDynamicTools: (provider: DynamicToolsProvider) => void;
  };
}

interface DocumentToolRuntimeState {
  documentUnderstandingToolProviderRegistered?: boolean;
  documentUnderstandingService?: DocumentUnderstandingService;
}

const isAiManagerLike = (manager: unknown): manager is AiManagerLike => {
  const candidate = manager as AiManagerLike;
  return typeof candidate?.toolsManager?.registerDynamicTools === 'function';
};

export class PluginDocumentUnderstandingServer extends Plugin {
  public service!: DocumentUnderstandingService;
  private aiToolsRegistered = false;
  private startupCompleted = false;
  private userWfTimer: NodeJS.Timeout | null = null;
  private userWfReconciling?: Promise<void>;
  private readonly handleAfterStart = async () => {
    this.registerAITools();
    await this.afterStart();
  };
  private readonly handleBeforeStop = async () => {
    await this.beforeStop();
  };
  private readonly handleExecutionAfterUpdate = async (
    execution: Model,
    options?: { transaction?: Transaction & { afterCommit?: (fn: () => void) => void } },
  ) => {
    const status = Number(execution.get('status'));
    if (status !== EXECUTION_STATUS.CANCELED && status !== EXECUTION_STATUS.ABORTED) return;
    const executionId = execution.get('id') as string | number | undefined;
    if (executionId == null) return;
    const runCancel = () => {
      cancelUserWorkflowNodesByExecution(this.app, this.service, executionId).catch(() => undefined);
    };
    if (options?.transaction?.afterCommit) {
      options.transaction.afterCommit(runCancel);
    } else {
      runCancel();
    }
  };
  private readonly tickUserWorkflowNodes = () => {
    if (this.db?.closed?.()) return Promise.resolve();
    if (this.userWfReconciling) return this.userWfReconciling;
    this.userWfReconciling = reconcileUserWorkflowNodes(this.app, this.service)
      .catch((err: unknown) => {
        this.app.logger.warn('Document Understanding user-workflow node reconciler warning:', err);
      })
      .finally(() => {
        this.userWfReconciling = undefined;
      });
    return this.userWfReconciling;
  };

  async afterAdd() {}

  async beforeLoad() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
  }

  async load() {
    this.service = new DocumentUnderstandingService(this.app, this.db);
    const runtimeState = this.app as typeof this.app & DocumentToolRuntimeState;
    runtimeState.documentUnderstandingService = this.service;

    // 1. Mount `du-rework` compatible Public Gateway (/api/du/v1/* & /api/v1/*) before dataSource
    this.app.use(createDuDisableBodyParserMiddleware(), {
      tag: 'docUnderstandingDisableBodyParser',
      before: 'bodyParser',
    });
    this.app.use(
      createDuGatewayRouter(() => this.service),
      {
        tag: 'docUnderstandingPublicGateway',
        before: 'dataSource',
        after: 'dataWrapping',
      },
    );

    // 2. Register NocoBase Admin/Operator REST actions
    this.registerActions();
    for (const action of DU_RUNTIME_ACTIONS) {
      this.app.acl.registerSnippet({
        name: `${DU_RUNTIME_SNIPPET_PREFIX}${action}`,
        actions: [`docUnderstandingRuntime:${action}`],
      });
      // Preserve existing grants; new runtime grants live outside plugin-management permissions.
      this.app.acl.registerSnippet({
        name: `pm.document-understanding.runtime.${action}`,
        actions: [`docUnderstandingRuntime:${action}`],
      });
    }
    this.app.acl.allow(
      'docUnderstanding',
      [
        'getMyRoles',
        'getWorkspaceCapabilities',
        'getWorkspaceRuntimeContext',
        'listWorkspaceFlows',
        'listRequests',
        'getRequest',
        'downloadRequestArtifact',
        'listOperations',
        'getOperation',
        'submitOperation',
        'cancelOperation',
        'resumeOperation',
        'getUsageSummary',
        'executePipeline',
        'getJobStatus',
        'listJobs',
        'cancelJob',
        'resumeJob',
      ],
      'loggedIn',
    );
    this.app.resourceManager.use(
      async (ctx, next) => {
        if (ctx.action.resourceName.startsWith('doc_understanding_')) {
          this.service.access.fail(403, 'Use the Document Understanding actions to access this resource.');
        }
        await next();
      },
      { tag: 'duPrivateCollections', after: 'auth', before: 'acl' },
    );

    // 3. Register NocoBase Workflow Instruction node (graceful when plugin-workflow is present)
    this.registerWorkflowInstruction();
    if (this.db.getCollection('executions')) {
      this.db.on('executions.afterUpdate', this.handleExecutionAfterUpdate);
    }

    // 4. Register Dynamic AI tools & startup catalog migration on app `afterStart`
    this.registerAITools();
    this.app.on('afterStart', this.handleAfterStart);
    this.app.on('beforeStop', this.handleBeforeStop);
    this.app.on('beforeReload', this.handleBeforeStop);
    this.app.on('beforeDestroy', this.handleBeforeStop);

    // 5. ACL snippet for admin settings & operations
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: ['docUnderstanding:*'],
    });
  }

  private registerActions() {
    const actions = defineActions(this);

    this.app.resource({
      name: 'docUnderstanding',
      actions: {
        ...defineWorkspaceActions(this.service, this.app),
        testFlowDraft: actions.executePipeline,
        getConfig: actions.getConfig,
        updateConfig: actions.updateConfig,
        getHealth: actions.getHealth,
        getWorkflowQueueStatus: actions.getWorkflowQueueStatus,
        setupWorkflowQueue: actions.setupWorkflowQueue,
        listLlmServices: actions.listLlmServices,
        listCatalog: actions.listCatalog,
        syncCatalog: actions.syncCatalog,
        listRoles: actions.listRoles,
        listRolePolicies: actions.listRolePolicies,
        toggleRolePolicy: actions.toggleRolePolicy,
        deleteRolePolicy: actions.deleteRolePolicy,
        getRolePolicy: actions.getRolePolicy,
        saveRolePolicy: actions.saveRolePolicy,
        listLegacyProfiles: actions.listLegacyProfiles,
        importLegacyProfile: actions.importLegacyProfile,
        getMyRoles: actions.getMyRoles,
        listOperations: actions.listOperations,
        getOperation: actions.getOperation,
        submitOperation: actions.submitOperation,
        cancelOperation: actions.cancelOperation,
        resumeOperation: actions.resumeOperation,
        getUsageSummary: actions.getUsageSummary,
        listEndpoints: actions.listEndpoints,
        createEndpoint: actions.createEndpoint,
        updateEndpoint: actions.updateEndpoint,
        deleteEndpoint: actions.deleteEndpoint,
        listPipelines: actions.listPipelines,
        createPipeline: actions.createPipeline,
        updatePipeline: actions.updatePipeline,
        deletePipeline: actions.deletePipeline,
        provisionPipelineWorkflow: actions.provisionPipelineWorkflow,
        executePipeline: actions.executePipeline,
        getJobStatus: actions.getJobStatus,
        listJobs: actions.listJobs,
        cancelJob: actions.cancelJob,
        resumeJob: actions.resumeJob,
        webhookCallback: actions.webhookCallback,
      },
    });
  }

  private registerWorkflowInstruction() {
    try {
      const workflow = (this.app.pm?.get?.('workflow') || this.app.pm?.get?.('@nocobase/plugin-workflow')) as
        | WorkflowPlugin
        | undefined;
      if (workflow?.registerInstruction) {
        workflow.registerInstruction('document-understanding', new DocumentUnderstandingWorkflowInstruction(workflow));
      }
    } catch (err) {
      this.app.logger.warn('Document Understanding: skipped workflow instruction registration.', err);
    }
  }

  private registerAITools() {
    if (this.aiToolsRegistered) return;
    try {
      const aiManager =
        (this.app as typeof this.app & { aiManager?: unknown }).aiManager ||
        (this.app.pm?.get?.('@nocobase/plugin-ai') as { aiManager?: unknown } | undefined)?.aiManager ||
        (this.app.pm?.get?.('ai') as { aiManager?: unknown } | undefined)?.aiManager;
      if (!isAiManagerLike(aiManager)) {
        return;
      }
      const runtimeState = this.app as typeof this.app & DocumentToolRuntimeState;
      runtimeState.documentUnderstandingService = this.service;
      if (!runtimeState.documentUnderstandingToolProviderRegistered) {
        aiManager.toolsManager.registerDynamicTools(async (register) => {
          const currentService = runtimeState.documentUnderstandingService;
          if (!currentService) return;
          await createDynamicPipelineToolsProvider(currentService)(register);
        });
        runtimeState.documentUnderstandingToolProviderRegistered = true;
      }
      this.aiToolsRegistered = true;
    } catch (err) {
      this.app.logger.warn('Document Understanding: Failed to register AI tools, continue without it.', err);
    }
  }

  async afterStart() {
    if (this.startupCompleted) return;
    this.startupCompleted = true;
    try {
      await this.service.initialize();
      // Automatically migrate/seed canonical `du-rework` v1 endpoints & pipelines on startup
      await seedDugateEndpoints(this.db);
      // Backfill any historical operations not yet mirrored into unified Jobs history
      await this.service.orchestrator.historyLedger.backfillMissingOperations();
      await this.tickUserWorkflowNodes();
      if (!this.userWfTimer) {
        this.userWfTimer = setInterval(this.tickUserWorkflowNodes, 30_000);
        this.userWfTimer.unref?.();
      }
    } catch (err) {
      this.startupCompleted = false;
      this.app.logger.warn('Document Understanding startup initialization / catalog sync warning:', err);
    }
  }

  async install() {
    try {
      await seedDugateEndpoints(this.db);
    } catch (err) {
      this.app.logger.warn('Document Understanding: catalog seed data could not be installed.', err);
    }
  }

  async afterEnable() {
    await this.afterStart();
  }

  async beforeDisable() {
    await this.beforeStop();
  }

  async afterDisable() {
    await this.beforeStop();
  }

  async remove() {
    await this.beforeStop();
  }

  async beforeStop() {
    this.db.off?.('executions.afterUpdate', this.handleExecutionAfterUpdate);
    this.app.off?.('afterStart', this.handleAfterStart);
    this.app.removeListener?.('afterStart', this.handleAfterStart);
    if (this.userWfTimer) {
      clearInterval(this.userWfTimer);
      this.userWfTimer = null;
    }
    await this.userWfReconciling;
    this.startupCompleted = false;
    this.service?.destroy();
    const runtimeState = this.app as typeof this.app & DocumentToolRuntimeState;
    if (runtimeState.documentUnderstandingService === this.service) {
      runtimeState.documentUnderstandingService = undefined;
    }
  }
}

export default PluginDocumentUnderstandingServer;
