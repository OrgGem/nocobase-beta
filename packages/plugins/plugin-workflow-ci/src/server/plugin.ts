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
import WorkflowPlugin, { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import { Plugin } from '@nocobase/server';
import {
  CI_GATE_RUNS_COLLECTION,
  CI_GIT_FEEDBACK_OUTBOX_COLLECTION,
  CI_INSTRUCTIONS,
  CI_MANAGER_ACL_SNIPPET,
  CI_MANAGER_RESOURCE,
  CI_PIPELINES_COLLECTION,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  SECRET_MASK,
  TEST_RUN_COMPLETED_EVENT,
} from '../shared/constants';
import type { CiPipelineRecord } from '../shared/types';
import { createCiManagerResourceActions } from './actions/ci-manager';
import { CiStageInstruction } from './instructions/CiInstructions';
import { AiTriageService } from './services/AiTriageService';
import { CiGateWorkflowService } from './services/CiGateWorkflowService';
import { EphemeralContainerService } from './services/EphemeralContainerService';
import { GitFeedbackService } from './services/GitFeedbackService';

export const CLUSTER_HOT_RELOAD_COMPLETED_EVENT = 'cluster-manager:hot-reload-completed';

function maskWebhookSecretInPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) return payload.map(maskWebhookSecretInPayload);
  const obj = payload as Record<string, unknown>;
  if (typeof obj.toJSON === 'function') {
    return maskWebhookSecretInPayload((obj as { toJSON: () => unknown }).toJSON());
  }
  const clone: Record<string, unknown> = { ...obj };
  if (typeof clone.webhookSecret === 'string' && clone.webhookSecret.length > 0) {
    clone.webhookSecret = SECRET_MASK;
  }
  if (Array.isArray(clone.data)) {
    clone.data = clone.data.map(maskWebhookSecretInPayload);
  } else if (clone.data && typeof clone.data === 'object') {
    clone.data = maskWebhookSecretInPayload(clone.data);
  }
  if (Array.isArray(clone.rows)) {
    clone.rows = clone.rows.map(maskWebhookSecretInPayload);
  }
  return clone;
}

export class PluginWorkflowCiServer extends Plugin {
  public gitFeedbackService!: GitFeedbackService;
  public containerService!: EphemeralContainerService;
  public aiTriageService!: AiTriageService;
  public workflowService!: CiGateWorkflowService;

  private handleTestRunCompleted = (testRun: Record<string, unknown>) => {
    if (!this.workflowService) return;
    const deferred = new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    })
      .then(() => this.workflowService.handleTestRunCompleted(testRun))
      .catch((error) => {
        this.app.logger?.warn?.('[plugin-workflow-ci] Failed to handle test-manager:run-completed event', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    this.workflowService.trackBackgroundTask(deferred);
  };

  private handlePortainerRunSaved = (
    model: Model,
    options?: { transaction?: { afterCommit?: (fn: () => void) => void } },
  ) => {
    const dispatch = () => {
      if (!this.workflowService) return;
      const deferred = new Promise<void>((resolve) => {
        setImmediate(resolve);
      })
        .then(() => this.workflowService.handlePortainerBuildRunSaved(model))
        .catch((error) => {
          this.app.logger?.warn?.('[plugin-workflow-ci] Failed to trigger pre-deploy CI gate from Portainer build', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      this.workflowService.trackBackgroundTask(deferred);
    };
    if (typeof options?.transaction?.afterCommit === 'function') {
      options.transaction.afterCommit(dispatch);
      return;
    }
    dispatch();
  };

  private handleClusterHotReloadCompleted = (payload: {
    operationId?: string;
    pluginName?: string;
    commitSha?: string;
  }) => {
    if (!this.workflowService) return;
    const deferred = new Promise<void>((resolve) => {
      setImmediate(resolve);
    })
      .then(() => this.workflowService.triggerClusterHotReloadSmoke(payload || {}))
      .catch((error) => {
        this.app.logger?.warn?.('[plugin-workflow-ci] Failed to trigger cluster hot-reload smoke run', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    this.workflowService.trackBackgroundTask(deferred);
  };

  private handleAfterStart = async () => {
    await this.workflowService?.start();
  };

  private handleStop = async () => {
    await this.workflowService?.stop();
  };

  private handleDestroy = async () => {
    this.app.off?.(TEST_RUN_COMPLETED_EVENT, this.handleTestRunCompleted);
    this.app.off?.(CLUSTER_HOT_RELOAD_COMPLETED_EVENT, this.handleClusterHotReloadCompleted);
    this.db.off(`${PORTAINER_PIPELINE_RUNS_COLLECTION}.afterSave`, this.handlePortainerRunSaved);
    this.app.off?.('afterStart', this.handleAfterStart);
    this.app.off?.('beforeStop', this.handleStop);
    this.app.off?.('beforeDestroy', this.handleDestroy);
    await this.workflowService?.stop();
  };

  async beforeLoad() {
    this.db.addMigrations({
      namespace: this.name,
      directory: resolve(__dirname, 'migrations'),
      context: {
        plugin: this,
      },
    });

    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });

    this.db.on(`${CI_PIPELINES_COLLECTION}.beforeSave`, async (model: Model) => {
      if (model.changed('key') && model.get('key')) {
        const cleanKey = String(model.get('key'))
          .trim()
          .replace(/[^a-zA-Z0-9_-]+/g, '-')
          .slice(0, 64);
        if (!cleanKey) {
          throw new Error('Valid CI pipeline key is required');
        }
        model.set('key', cleanKey);
      }

      if (this.workflowService) {
        await this.workflowService.assertValidPipelineConfiguration(model.toJSON() as Partial<CiPipelineRecord>);
      }

      if (model.changed('webhookSecret')) {
        const rawVal = model.get('webhookSecret');
        if (rawVal === SECRET_MASK) {
          model.set('webhookSecret', model.previous('webhookSecret'));
        } else if (typeof rawVal === 'string' && rawVal.trim()) {
          const encryptor = (this.app as unknown as { aesEncryptor?: { encrypt(v: string): Promise<string> | string } })
            .aesEncryptor;
          if (encryptor) {
            model.set('webhookSecret', await encryptor.encrypt(rawVal.trim()));
          }
        }
      }
    });
  }

  async load() {
    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowPlugin
      | undefined;

    this.gitFeedbackService = new GitFeedbackService(this.app);
    this.containerService = new EphemeralContainerService(this.app);
    this.aiTriageService = new AiTriageService(this.app);
    this.workflowService = new CiGateWorkflowService(
      this.app,
      workflow,
      this.gitFeedbackService,
      this.containerService,
      this.aiTriageService,
    );

    if (workflow?.registerInstruction) {
      workflow.registerInstruction(
        CI_INSTRUCTIONS.dispatchRun,
        new CiStageInstruction(workflow, this.workflowService, 'dispatch'),
      );
      workflow.registerInstruction(
        CI_INSTRUCTIONS.aiTriage,
        new CiStageInstruction(workflow, this.workflowService, 'triage'),
      );
      workflow.registerInstruction(
        CI_INSTRUCTIONS.publishGitFeedback,
        new CiStageInstruction(workflow, this.workflowService, 'feedback'),
      );
      workflow.registerInstruction(
        CI_INSTRUCTIONS.waitApproval,
        new CiStageInstruction(workflow, this.workflowService, 'wait_approval'),
      );
      workflow.registerInstruction(
        CI_INSTRUCTIONS.promoteDeploy,
        new CiStageInstruction(workflow, this.workflowService, 'promote'),
      );
    }

    this.app.resourceManager.define({
      name: CI_MANAGER_RESOURCE,
      actions: createCiManagerResourceActions(this.app, () => this.workflowService),
    });

    this.app.resourceManager.use(async (ctx, next) => {
      // Custom CI tasks share the manual inbox. Other manual workflow forms retain their own submit handler.
      if (
        ctx.action?.resourceName === 'workflowManualTasks' &&
        ctx.action.actionName === 'submit' &&
        ctx.action.params?.values?.result?._ === 'ci-approve'
      ) {
        const actor = ctx.state?.currentUser;
        if (!actor?.id) ctx.throw(401, 'Authentication required');
        const taskId = Number(ctx.action.params.filterByTk);
        if (!Number.isSafeInteger(taskId) || taskId <= 0) ctx.throw(400, 'Invalid approval task ID');
        const task = await this.app.db.getRepository('workflowManualTasks').findOne({ filterByTk: taskId });
        if (!task || Number(task.get('userId')) !== Number(actor.id)) ctx.throw(403, 'Not assigned to this task');
        const jobId = Number(task.get('jobId'));
        const gate = await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({
          filter: { pendingJobId: jobId, state: 'waiting_approval', approvalState: 'pending' },
        });
        const job = await this.app.db.getRepository('jobs').findOne({ filterByTk: jobId });
        const execution = await this.app.db
          .getRepository('executions')
          .findOne({ filterByTk: task.get('executionId') });
        if (
          !gate ||
          task.get('status') !== JOB_STATUS.PENDING ||
          job?.get('status') !== JOB_STATUS.PENDING ||
          Number(job.get('executionId')) !== Number(gate.get('executionId')) ||
          Number(task.get('executionId')) !== Number(gate.get('executionId')) ||
          execution?.get('status') !== EXECUTION_STATUS.STARTED
        )
          ctx.throw(409, 'This CI approval is no longer pending');
        ctx.body = await this.workflowService.approveDiffAndPromote(Number(gate.get('id')), {
          userId: Number(actor.id),
          username: String(actor.nickname || actor.username || actor.id),
          isCiAdmin: false,
        });
        return;
      }
      await next();
      if (ctx.action?.resourceName === CI_PIPELINES_COLLECTION && ctx.body) {
        ctx.body = maskWebhookSecretInPayload(ctx.body);
      }
    });

    this.app.acl.registerSnippet({
      name: CI_MANAGER_ACL_SNIPPET,
      actions: [
        `${CI_PIPELINES_COLLECTION}:*`,
        `${CI_GATE_RUNS_COLLECTION}:*`,
        `${CI_GIT_FEEDBACK_OUTBOX_COLLECTION}:*`,
        `${CI_MANAGER_RESOURCE}:*`,
      ],
    });

    const teamActions = [
      'listMeta',
      'listGateRuns',
      'triggerGate',
      'rerunReleaseBuild',
      'approveDiffAndPromote',
      'clearPromotionHalt',
      'triggerHotReloadSmoke',
      'pollNow',
    ];
    for (const action of teamActions) {
      this.app.acl.allow(CI_MANAGER_RESOURCE, action, 'loggedIn');
    }

    this.app.acl.allow(CI_MANAGER_RESOURCE, 'webhook', 'public');

    this.app.on?.(TEST_RUN_COMPLETED_EVENT, this.handleTestRunCompleted);
    this.app.on?.(CLUSTER_HOT_RELOAD_COMPLETED_EVENT, this.handleClusterHotReloadCompleted);
    this.db.on(`${PORTAINER_PIPELINE_RUNS_COLLECTION}.afterSave`, this.handlePortainerRunSaved);
    this.app.on?.('afterStart', this.handleAfterStart);
    if (typeof this.app.prependListener === 'function') {
      (this.handleStop as { _reinitializable?: boolean })._reinitializable = true;
      this.app.prependListener('beforeStop', this.handleStop);
    } else {
      this.app.on?.('beforeStop', this.handleStop);
    }
    this.app.on?.('beforeReload', this.handleStop);
    this.app.on?.('beforeDestroy', this.handleDestroy);
    const alreadyStarted =
      typeof (this.app as unknown as { isStarted?: () => Promise<boolean> }).isStarted === 'function'
        ? await (this.app as unknown as { isStarted: () => Promise<boolean> }).isStarted()
        : Boolean((this.app as unknown as { _started?: unknown })._started);
    if (alreadyStarted) {
      await this.handleAfterStart();
    }
  }

  async beforeDisable() {
    await this.handleDestroy();
  }
}

export default PluginWorkflowCiServer;
