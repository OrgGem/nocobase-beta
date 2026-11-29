/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_SEC,
  DEFAULT_TIMEOUT_MS,
  PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  PORTAINER_GIT_PIPELINES_COLLECTION,
  PORTAINER_INSTANCES_COLLECTION,
} from './constants';

export const portainerInstancesCollection = {
  name: PORTAINER_INSTANCES_COLLECTION,
  title: 'Portainer Instances',
  hidden: true,
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'name', type: 'string' },
    { name: 'baseUrl', type: 'string' },
    { name: 'apiKey', type: 'text' },
    { name: 'gitUsername', type: 'string' },
    { name: 'gitAccessToken', type: 'text' },
    { name: 'gitCredentialId', type: 'integer' },
    { name: 'allowInsecureTls', type: 'boolean', defaultValue: false },
    { name: 'defaultTimeoutMs', type: 'integer', defaultValue: DEFAULT_TIMEOUT_MS },
    { name: 'isDefault', type: 'boolean', defaultValue: false },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'lastHealthStatus', type: 'string' },
    { name: 'lastVersion', type: 'string' },
    { name: 'lastCheckedAt', type: 'date' },
  ],
};

export const portainerGitPipelinesCollection = {
  name: PORTAINER_GIT_PIPELINES_COLLECTION,
  title: 'Portainer Git Build & Deploy Pipelines',
  hidden: true,
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'name', type: 'string' },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'branch', type: 'string' },
    { name: 'pollIntervalSec', type: 'integer', defaultValue: DEFAULT_POLL_INTERVAL_SEC },
    { name: 'lastKnownSha', type: 'string' },
    { name: 'lastCheckedAt', type: 'date' },
    { name: 'lastCheckError', type: 'text' },
    { name: 'injectGitEnv', type: 'boolean', defaultValue: true },
    { name: 'imageTagEnvName', type: 'string', defaultValue: 'IMAGE_TAG' },
    { name: 'imageTagTemplate', type: 'string', defaultValue: '{{shortSha}}' },
    { name: 'buildInstanceId', type: 'bigInt' },
    { name: 'buildEndpointId', type: 'integer' },
    { name: 'buildStackId', type: 'integer' },
    { name: 'buildStackName', type: 'string' },
    { name: 'buildGitReference', type: 'string' },
    { name: 'buildRepullImage', type: 'boolean', defaultValue: true },
    { name: 'buildPrune', type: 'boolean', defaultValue: false },
    { name: 'buildWaitMode', type: 'string', defaultValue: 'settlement' },
    { name: 'buildEnvText', type: 'text' },
    { name: 'buildTimeoutMs', type: 'integer', defaultValue: DEFAULT_BUILD_TIMEOUT_MS },
    { name: 'deployEnabled', type: 'boolean', defaultValue: false },
    { name: 'deployInstanceId', type: 'bigInt' },
    { name: 'deployEndpointId', type: 'integer' },
    { name: 'deployStackId', type: 'integer' },
    { name: 'deployStackName', type: 'string' },
    { name: 'deployGitReference', type: 'string' },
    { name: 'deployRepullImage', type: 'boolean', defaultValue: true },
    { name: 'deployPrune', type: 'boolean', defaultValue: false },
    { name: 'deployEnvText', type: 'text' },
    { name: 'deployTimeoutMs', type: 'integer', defaultValue: DEFAULT_TIMEOUT_MS },
    { name: 'lastRunId', type: 'bigInt' },
    { name: 'lastRunState', type: 'string' },
    { name: 'lastRunAt', type: 'date' },
  ],
};

export const portainerGitPipelineRunsCollection = {
  name: PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  title: 'Portainer Git Pipeline Runs',
  hidden: true,
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'pipelineId', type: 'bigInt' },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'branch', type: 'string' },
    { name: 'commitSha', type: 'string' },
    { name: 'previousSha', type: 'string' },
    { name: 'commitMessage', type: 'text' },
    { name: 'triggeredBy', type: 'string' },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'workflowKey', type: 'string' },
    { name: 'executionId', type: 'bigInt' },
    { name: 'state', type: 'string' },
    { name: 'currentStage', type: 'string' },
    { name: 'deployEnabled', type: 'boolean' },
    { name: 'appliedEnv', type: 'json' },
    { name: 'buildResult', type: 'json' },
    { name: 'deployResult', type: 'json' },
    { name: 'errorMessage', type: 'text' },
    { name: 'startedAt', type: 'date' },
    { name: 'finishedAt', type: 'date' },
    { name: 'durationMs', type: 'integer' },
  ],
};
