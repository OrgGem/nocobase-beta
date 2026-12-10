/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_RUNS_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_RUNS_COLLECTION,
  title: 'Test Runs',
  indexes: [
    { fields: ['tenantId'] },
    { fields: ['verdict'] },
    { fields: ['cleanupPending', 'stage'] },
    { fields: ['portainerPipelineRunId'] },
    { fields: ['gitRepositoryId', 'mrIid'] },
    { fields: ['gitCommitSha'] },
  ],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'runKind', type: 'string', length: 32, defaultValue: 'test_suite' },
    { name: 'suiteId', type: 'bigInt' },
    { name: 'triggerSource', type: 'string', length: 32, defaultValue: 'manual' },
    { name: 'triggeredByUser', type: 'string', length: 128 },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'gitBranch', type: 'string', length: 255 },
    { name: 'gitTargetBranch', type: 'string', length: 255 },
    { name: 'gitBaseSha', type: 'string', length: 64 },
    { name: 'gitCommitSha', type: 'string', length: 64 },
    { name: 'gitCommitMessage', type: 'text' },
    { name: 'mrIid', type: 'bigInt' },
    { name: 'portainerPipelineId', type: 'bigInt' },
    { name: 'portainerPipelineRunId', type: 'bigInt' },
    { name: 'ephemeralSchemaName', type: 'string', length: 64 },
    { name: 'retryAttempt', type: 'integer', defaultValue: 0 },
    { name: 'parentRunId', type: 'bigInt' },
    { name: 'reportFormat', type: 'string', length: 32 },
    { name: 'ciGateStatus', type: 'string', length: 32, defaultValue: 'none' },
    { name: 'aiTriageSummary', type: 'json' },
    { name: 'workflowKey', type: 'string', length: 128 },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'executionId', type: 'bigInt' },
    { name: 'pendingJobId', type: 'bigInt' },
    { name: 'stage', type: 'string', length: 32, defaultValue: 'queued' },
    { name: 'verdict', type: 'string', length: 32, defaultValue: 'queued' },
    { name: 'verdictReasonCode', type: 'string', length: 64 },
    { name: 'materializedAt', type: 'date' },
    { name: 'pendingRunSpec', type: 'json' },
    { name: 'frozenManifest', type: 'json' },
    { name: 'cleanupPending', type: 'boolean', defaultValue: false },
    { name: 'ingestReceipts', type: 'json' },
    { name: 'onlyCaseIds', type: 'json' },
    { name: 'summaryMetrics', type: 'json' },
    { name: 'environmentSnapshot', type: 'json' },
    { name: 'errorMessage', type: 'text' },
    { name: 'startedAt', type: 'date' },
    { name: 'finishedAt', type: 'date' },
    { name: 'durationMs', type: 'integer' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
