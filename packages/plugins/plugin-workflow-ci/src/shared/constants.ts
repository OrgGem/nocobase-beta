/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-workflow-ci';
export const CI_MANAGER_RESOURCE = 'ciManager';
export const CI_MANAGER_ACL_SNIPPET = 'pm.plugin-workflow-ci';

export const CI_PIPELINES_COLLECTION = 'ciPipelines';
export const CI_GATE_RUNS_COLLECTION = 'ciGateRuns';
export const CI_GIT_FEEDBACK_OUTBOX_COLLECTION = 'ciGitFeedbackOutbox';

export const CI_MANAGED_WORKFLOW_KEY = 'workflow-ci-gate-pipeline';
export const CI_WORKFLOW_TEMPLATE_MARKER = 'workflowCiManaged';
export const CI_WORKFLOW_TEMPLATE_VERSION = 2;
export const CI_WORKFLOW_GROUP_KEY = 'extended';

export const CI_INSTRUCTIONS = {
  dispatchRun: 'ci-dispatch-run',
  aiTriage: 'ci-ai-triage',
  publishGitFeedback: 'ci-publish-git-feedback',
  waitApproval: 'ci-wait-approval',
  promoteDeploy: 'ci-promote-deploy',
} as const;

export const TEST_TENANTS_COLLECTION = 'testTenants';
export const TEST_RUNS_COLLECTION = 'testRuns';
export const TEST_CASE_RESULTS_COLLECTION = 'testCaseResults';
export const TEST_RUN_COMPLETED_EVENT = 'test-manager:run-completed';

export const GIT_REPOSITORIES_COLLECTION = 'gitRepositories';
export const GIT_ACCOUNTS_COLLECTION = 'gitAccounts';
export const GIT_REVIEW_REQUESTS_COLLECTION = 'gitReviewRequests';

export const PORTAINER_INSTANCES_COLLECTION = 'portainerInstances';
export const PORTAINER_PIPELINES_COLLECTION = 'portainerGitPipelines';
export const PORTAINER_PIPELINE_RUNS_COLLECTION = 'portainerGitPipelineRuns';

export const AGENT_LOOP_PATTERNS_COLLECTION = 'agentLoopPatterns';
export const AGENT_LOOP_RUNS_COLLECTION = 'agentLoopRuns';

export const SECRET_MASK = '••••••••';
export const DEFAULT_CI_TIMEOUT_MS = 600_000;
export const CI_RECONCILE_INTERVAL_MS = 30_000;
export const CI_MR_POLL_INTERVAL_MS = 120_000;
