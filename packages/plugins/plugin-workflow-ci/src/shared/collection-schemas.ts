/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CI_GATE_RUNS_COLLECTION, CI_PIPELINES_COLLECTION } from './constants';

export const ciPipelinesCollectionSchema = {
  name: CI_PIPELINES_COLLECTION,
  title: 'CI Pipelines',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'key', type: 'string', interface: 'input' },
    { name: 'name', type: 'string', interface: 'input' },
    { name: 'enabled', type: 'boolean', interface: 'checkbox' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'gitRepositoryId', type: 'bigInt', interface: 'integer' },
    { name: 'branchPattern', type: 'string', interface: 'input' },
    { name: 'protectedBranches', type: 'json', interface: 'json' },
    { name: 'triggerOnPush', type: 'boolean', interface: 'checkbox' },
    { name: 'triggerOnMergeRequest', type: 'boolean', interface: 'checkbox' },
    { name: 'pollMergeRequests', type: 'boolean', interface: 'checkbox' },
    { name: 'runnerBackend', type: 'string', interface: 'select' },
    { name: 'portainerInstanceId', type: 'bigInt', interface: 'integer' },
    { name: 'portainerEndpointId', type: 'bigInt', interface: 'integer' },
    { name: 'runnerImage', type: 'string', interface: 'input' },
    { name: 'runnerCommand', type: 'text', interface: 'textarea' },
    { name: 'runnerNetwork', type: 'string', interface: 'input' },
    { name: 'runnerEnv', type: 'json', interface: 'json' },
    { name: 'runnerTimeoutMs', type: 'integer', interface: 'integer' },
    { name: 'qaInstanceId', type: 'bigInt', interface: 'integer' },
    { name: 'qaEndpointId', type: 'bigInt', interface: 'integer' },
    { name: 'qaStackId', type: 'bigInt', interface: 'integer' },
    { name: 'qaAppServices', type: 'json', interface: 'json' },
    { name: 'publishCommitStatus', type: 'boolean', interface: 'checkbox' },
    { name: 'statusContext', type: 'string', interface: 'input' },
    { name: 'publishPrComment', type: 'boolean', interface: 'checkbox' },
    { name: 'enrichGitReview', type: 'boolean', interface: 'checkbox' },
    { name: 'portainerPipelineId', type: 'bigInt', interface: 'integer' },
    { name: 'deployStackId', type: 'bigInt', interface: 'integer' },
    { name: 'deployEndpointId', type: 'bigInt', interface: 'integer' },
    { name: 'deployInstanceId', type: 'bigInt', interface: 'integer' },
    { name: 'deployGateMode', type: 'string', interface: 'select' },
    { name: 'gateApproverIds', type: 'json', interface: 'json' },
    { name: 'dbBackwardCompatible', type: 'boolean', interface: 'checkbox' },
    { name: 'promotionHalted', type: 'boolean', interface: 'checkbox' },
    { name: 'promotionHaltReason', type: 'text', interface: 'textarea' },
    { name: 'lastKnownGoodSnapshot', type: 'json', interface: 'json' },
    { name: 'enableAiTriage', type: 'boolean', interface: 'checkbox' },
    { name: 'agentLoopPatternKey', type: 'string', interface: 'input' },
    { name: 'smokeOnClusterHotReload', type: 'boolean', interface: 'checkbox' },
  ],
};

export const ciGateRunsCollectionSchema = {
  name: CI_GATE_RUNS_COLLECTION,
  title: 'CI Gate Runs',
  autoGenId: true,
  fields: [
    { name: 'id', type: 'bigInt', interface: 'id' },
    { name: 'pipelineId', type: 'bigInt', interface: 'integer' },
    { name: 'tenantId', type: 'bigInt', interface: 'integer' },
    { name: 'testRunId', type: 'bigInt', interface: 'integer' },
    { name: 'buildRunId', type: 'bigInt', interface: 'integer' },
    { name: 'operationId', type: 'string', interface: 'input' },
    { name: 'gitRepositoryId', type: 'bigInt', interface: 'integer' },
    { name: 'eventType', type: 'string', interface: 'select' },
    { name: 'branch', type: 'string', interface: 'input' },
    { name: 'targetBranch', type: 'string', interface: 'input' },
    { name: 'commitSha', type: 'string', interface: 'input' },
    { name: 'baseSha', type: 'string', interface: 'input' },
    { name: 'mrIid', type: 'bigInt', interface: 'integer' },
    { name: 'state', type: 'string', interface: 'select' },
    { name: 'testVerdict', type: 'string', interface: 'input' },
    { name: 'verdictReasonCode', type: 'string', interface: 'input' },
    { name: 'approvalState', type: 'string', interface: 'select' },
    { name: 'approvalRecord', type: 'json', interface: 'json' },
    { name: 'deployOutcome', type: 'string', interface: 'select' },
    { name: 'rollbackRecord', type: 'json', interface: 'json' },
    { name: 'commitStatusState', type: 'string', interface: 'select' },
    { name: 'gitFeedbackSyncState', type: 'string', interface: 'select' },
    { name: 'prCommentId', type: 'string', interface: 'input' },
    { name: 'ephemeralContainerId', type: 'string', interface: 'input' },
    { name: 'deployTargetSummary', type: 'json', interface: 'json' },
    { name: 'triageResult', type: 'json', interface: 'json' },
    { name: 'errorMessage', type: 'text', interface: 'textarea' },
    { name: 'startedAt', type: 'date', interface: 'datetime' },
    { name: 'finishedAt', type: 'date', interface: 'datetime' },
    { name: 'durationMs', type: 'integer', interface: 'integer' },
  ],
};

export const allWorkflowCiCollections = [ciPipelinesCollectionSchema, ciGateRunsCollectionSchema];
