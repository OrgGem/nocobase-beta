/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from './constants';

export const testTenantsCollectionSchema = {
  name: TEST_TENANTS_COLLECTION,
  title: 'Test Tenants',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'key', type: 'string', interface: 'input' },
    { name: 'name', type: 'string', interface: 'input' },
    { name: 'description', type: 'text', interface: 'textarea' },
    { name: 'enabled', type: 'boolean', interface: 'checkbox' },
    { name: 'isolationMode', type: 'string', interface: 'select' },
    { name: 'sourceConnectionKey', type: 'string', interface: 'input' },
    { name: 'dataSourceKey', type: 'string', interface: 'input' },
    { name: 'postgresDatabase', type: 'string', interface: 'input' },
    { name: 'postgresSchema', type: 'string', interface: 'input' },
    { name: 'ddlSql', type: 'text', interface: 'textarea' },
    { name: 'schemaInitialized', type: 'boolean', interface: 'checkbox' },
    { name: 'lastSchemaSyncAt', type: 'date', interface: 'datetime' },
    { name: 'gitRepositoryId', type: 'bigInt', interface: 'integer' },
    { name: 'gitBranch', type: 'string', interface: 'input' },
    { name: 'portainerPipelineId', type: 'bigInt', interface: 'integer' },
    { name: 'autoRunOnDeploy', type: 'boolean', interface: 'checkbox' },
    { name: 'autoRunSuiteTags', type: 'json', interface: 'json' },
    { name: 'ephemeralSchemaPerRun', type: 'boolean', interface: 'checkbox' },
    { name: 'autoDiscoverCases', type: 'boolean', interface: 'checkbox' },
    { name: 'cancelSupersededRuns', type: 'boolean', interface: 'checkbox' },
    { name: 'flakyAutoRetryCount', type: 'integer', interface: 'integer' },
    { name: 'targetBaseUrl', type: 'string', interface: 'input' },
    { name: 'executionWorkflowKey', type: 'string', interface: 'input' },
    { name: 'runnerWebhookUrl', type: 'string', interface: 'input' },
    { name: 'playwrightPortainerInstanceId', type: 'bigInt', interface: 'integer' },
    { name: 'playwrightEndpointId', type: 'bigInt', interface: 'integer' },
    { name: 'playwrightStackId', type: 'bigInt', interface: 'integer' },
    { name: 'playwrightWaitMode', type: 'string', interface: 'select' },
    { name: 'allowedRoles', type: 'json', interface: 'json' },
  ],
};

export const testSuitesCollectionSchema = {
  name: TEST_SUITES_COLLECTION,
  title: 'Test Suites',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'key', type: 'string', interface: 'input' },
    { name: 'name', type: 'string', interface: 'input' },
    { name: 'kind', type: 'string', interface: 'select' },
    { name: 'runnerMode', type: 'string', interface: 'select' },
    { name: 'executionWorkflowKey', type: 'string', interface: 'input' },
    { name: 'runnerWebhookUrl', type: 'string', interface: 'input' },
    { name: 'gitFilePath', type: 'string', interface: 'input' },
    { name: 'tags', type: 'json', interface: 'json' },
    { name: 'enabled', type: 'boolean', interface: 'checkbox' },
    { name: 'description', type: 'text', interface: 'textarea' },
  ],
};

export const testDatasetsCollectionSchema = {
  name: TEST_DATASETS_COLLECTION,
  title: 'Test Datasets',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'name', type: 'string', interface: 'input' },
    { name: 'description', type: 'text', interface: 'textarea' },
    { name: 'seedTables', type: 'json', interface: 'json' },
    { name: 'seedSql', type: 'text', interface: 'textarea' },
    { name: 'inputPayload', type: 'json', interface: 'json' },
    { name: 'expectedOutput', type: 'json', interface: 'json' },
    { name: 'expectedDbState', type: 'json', interface: 'json' },
    { name: 'diffRules', type: 'json', interface: 'json' },
    { name: 'baselineVersion', type: 'integer', interface: 'integer' },
    { name: 'lastApprovedBy', type: 'string', interface: 'input' },
    { name: 'lastApprovedAt', type: 'date', interface: 'datetime' },
  ],
};

export const testCasesCollectionSchema = {
  name: TEST_CASES_COLLECTION,
  title: 'Test Cases',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'suiteId', type: 'bigInt', interface: 'integer' },
    { name: 'datasetId', type: 'bigInt', interface: 'integer' },
    { name: 'code', type: 'string', interface: 'input' },
    { name: 'title', type: 'string', interface: 'input' },
    { name: 'runnerMode', type: 'string', interface: 'select' },
    { name: 'endpointPath', type: 'string', interface: 'input' },
    { name: 'httpMethod', type: 'string', interface: 'select' },
    { name: 'playwrightGrep', type: 'string', interface: 'input' },
    { name: 'tags', type: 'json', interface: 'json' },
    { name: 'enabled', type: 'boolean', interface: 'checkbox' },
    { name: 'sortOrder', type: 'integer', interface: 'integer' },
  ],
};

export const testRunsCollectionSchema = {
  name: TEST_RUNS_COLLECTION,
  title: 'Test Runs',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'runKind', type: 'string', interface: 'select' },
    { name: 'suiteId', type: 'bigInt', interface: 'integer' },
    { name: 'triggerSource', type: 'string', interface: 'select' },
    { name: 'triggeredByUser', type: 'string', interface: 'input' },
    { name: 'gitRepositoryId', type: 'bigInt', interface: 'integer' },
    { name: 'gitBranch', type: 'string', interface: 'input' },
    { name: 'gitTargetBranch', type: 'string', interface: 'input' },
    { name: 'gitBaseSha', type: 'string', interface: 'input' },
    { name: 'gitCommitSha', type: 'string', interface: 'input' },
    { name: 'mrIid', type: 'bigInt', interface: 'integer' },
    { name: 'portainerPipelineRunId', type: 'bigInt', interface: 'integer' },
    { name: 'ephemeralSchemaName', type: 'string', interface: 'input' },
    { name: 'retryAttempt', type: 'integer', interface: 'integer' },
    { name: 'parentRunId', type: 'bigInt', interface: 'integer' },
    { name: 'reportFormat', type: 'string', interface: 'select' },
    { name: 'ciGateStatus', type: 'string', interface: 'select' },
    { name: 'aiTriageSummary', type: 'json', interface: 'json' },
    { name: 'stage', type: 'string', interface: 'select' },
    { name: 'verdict', type: 'string', interface: 'select' },
    { name: 'summaryMetrics', type: 'json', interface: 'json' },
    { name: 'errorMessage', type: 'text', interface: 'textarea' },
    { name: 'startedAt', type: 'date', interface: 'datetime' },
    { name: 'finishedAt', type: 'date', interface: 'datetime' },
    { name: 'durationMs', type: 'integer', interface: 'integer' },
  ],
};

export const testCaseResultsCollectionSchema = {
  name: TEST_CASE_RESULTS_COLLECTION,
  title: 'Test Case Results',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'runId', type: 'bigInt', interface: 'integer' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'suiteId', type: 'bigInt', interface: 'integer' },
    { name: 'caseId', type: 'bigInt', interface: 'integer' },
    { name: 'datasetId', type: 'bigInt', interface: 'integer' },
    { name: 'caseCode', type: 'string', interface: 'input' },
    { name: 'caseTitle', type: 'string', interface: 'input' },
    { name: 'suiteKind', type: 'string', interface: 'select' },
    { name: 'status', type: 'string', interface: 'select' },
    { name: 'durationMs', type: 'integer', interface: 'integer' },
    { name: 'actualOutput', type: 'json', interface: 'json' },
    { name: 'actualDbState', type: 'json', interface: 'json' },
    { name: 'diffReport', type: 'json', interface: 'json' },
    { name: 'artifacts', type: 'json', interface: 'json' },
    { name: 'errorMessage', type: 'text', interface: 'textarea' },
    { name: 'stackTrace', type: 'text', interface: 'textarea' },
  ],
};

export const allTestManagerCollections = [
  testTenantsCollectionSchema,
  testSuitesCollectionSchema,
  testDatasetsCollectionSchema,
  testCasesCollectionSchema,
  testRunsCollectionSchema,
  testCaseResultsCollectionSchema,
];
