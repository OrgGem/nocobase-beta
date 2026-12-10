/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { CI_GATE_RUNS_COLLECTION } from '../../shared/constants';

export default {
  name: CI_GATE_RUNS_COLLECTION,
  title: 'CI Gate Runs',
  indexes: [
    { fields: ['pipelineId'] },
    { fields: ['testRunId'] },
    { fields: ['deliveryKey'], unique: true },
    { fields: ['buildRunId'] },
    { fields: ['operationId'] },
    { fields: ['state'] },
    { fields: ['commitSha'] },
    { fields: ['pipelineId', 'eventType', 'commitSha'] },
  ],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'pipelineId', type: 'bigInt', allowNull: false },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'testRunId', type: 'bigInt' },
    { name: 'buildRunId', type: 'bigInt' },
    { name: 'deliveryKey', type: 'string', length: 64 },
    { name: 'releaseConfigHash', type: 'string', length: 64 },
    { name: 'promotionStartedAt', type: 'date' },
    { name: 'operationId', type: 'string', length: 128 },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'eventType', type: 'string', length: 32, defaultValue: 'manual' },
    { name: 'branch', type: 'string', length: 255, allowNull: false },
    { name: 'targetBranch', type: 'string', length: 255 },
    { name: 'commitSha', type: 'string', length: 64, allowNull: false },
    { name: 'baseSha', type: 'string', length: 64 },
    { name: 'commitMessage', type: 'text' },
    { name: 'mrIid', type: 'bigInt' },
    { name: 'workflowKey', type: 'string', length: 128 },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'executionId', type: 'bigInt' },
    { name: 'pendingJobId', type: 'bigInt' },
    { name: 'state', type: 'string', length: 32, defaultValue: 'queued' },
    { name: 'testVerdict', type: 'string', length: 32 },
    { name: 'verdictReasonCode', type: 'string', length: 64 },
    { name: 'approvalState', type: 'string', length: 32, defaultValue: 'not_required' },
    { name: 'approvalRecord', type: 'json' },
    { name: 'deployOutcome', type: 'string', length: 32, defaultValue: 'not_applicable' },
    { name: 'rollbackRecord', type: 'json' },
    { name: 'commitStatusState', type: 'string', length: 32 },
    { name: 'gitFeedbackSyncState', type: 'string', length: 32 },
    { name: 'prCommentId', type: 'string', length: 64 },
    { name: 'ephemeralContainerId', type: 'string', length: 128 },
    { name: 'deployTargetSummary', type: 'json' },
    { name: 'triageResult', type: 'json' },
    { name: 'logs', type: 'text' },
    { name: 'errorMessage', type: 'text' },
    { name: 'startedAt', type: 'date' },
    { name: 'finishedAt', type: 'date' },
    { name: 'durationMs', type: 'integer' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
