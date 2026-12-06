/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-test-manager';
export const TEST_MANAGER_RESOURCE = 'testManager';
export const TEST_MANAGER_ACL_SNIPPET = 'pm.plugin-test-manager';

export const EXTERNAL_POSTGRES_TYPE = 'postgres-external';

export const TEST_TENANTS_COLLECTION = 'testTenants';
export const TEST_TENANT_MIGRATION_STATES_COLLECTION = 'testTenantMigrationStates';
export const TEST_SUITES_COLLECTION = 'testSuites';
export const TEST_CASES_COLLECTION = 'testCases';
export const TEST_DATASETS_COLLECTION = 'testDatasets';
export const TEST_DATASET_REVISIONS_COLLECTION = 'testDatasetRevisions';
export const TEST_RUNS_COLLECTION = 'testRuns';
export const TEST_CASE_RESULTS_COLLECTION = 'testCaseResults';

export const MANAGED_WORKFLOW_KEY = 'test-manager-execution-pipeline';
export const RUNNER_WORKFLOW_KEY_PREFIX = 'tm-runner-';
export const WORKFLOW_INSTRUCTION_TYPE = 'test-manager-execute-run';
export const WORKFLOW_STAGE_INSTRUCTIONS = {
  prepareEnv: 'test-manager-prepare-env',
  dispatchCases: 'test-manager-dispatch-cases',
  evaluateDiff: 'test-manager-evaluate-diff',
  submitResults: 'test-manager-submit-results',
} as const;
export const WORKFLOW_TEMPLATE_MARKER = 'testManagerManaged';
export const WORKFLOW_TEMPLATE_VERSION = 3;
export const WORKFLOW_GROUP_KEY = 'extended';

export const EPHEMERAL_SCHEMA_PREFIX = 'tm_ci_';
export const AUTO_DISCOVERED_SUITE_KEY = 'ci-auto-discovered';
export const TEST_RUN_COMPLETED_EVENT = 'test-manager:run-completed';

export const PORTAINER_PIPELINES_COLLECTION = 'portainerGitPipelines';
export const PORTAINER_PIPELINE_RUNS_COLLECTION = 'portainerGitPipelineRuns';
export const PORTAINER_INSTANCES_COLLECTION = 'portainerInstances';
export const GIT_REPOSITORIES_COLLECTION = 'gitRepositories';

export const SECRET_MASK = '••••••••';
export const DEFAULT_E2E_TIMEOUT_MS = 300_000;
export const DEFAULT_WEBHOOK_DISPATCH_TIMEOUT_MS = 15_000;
export const RECONCILE_INTERVAL_MS = 30_000;

export const RESERVED_PG_SCHEMAS = new Set(['public', 'information_schema', 'pg_catalog', 'pg_toast']);
