/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

// Private outbox and checkpoints. Never expose this collection through generic CRUD or workflow context.
export default defineCollection({
  name: 'aiKnowledgeBaseVectorizationRuns',
  fields: [
    { type: 'uid', name: 'id', primaryKey: true },
    { type: 'string', name: 'documentId', index: true },
    { type: 'string', name: 'knowledgeBaseId' },
    { type: 'string', name: 'activeKey', unique: true },
    { type: 'string', name: 'requestedRevision' },
    { type: 'string', name: 'revision' },
    { type: 'string', name: 'token' },
    { type: 'string', name: 'status', defaultValue: 'queued', index: true },
    { type: 'string', name: 'stage', defaultValue: 'prepare' },
    { type: 'string', name: 'workflowId' },
    { type: 'string', name: 'executionId' },
    { type: 'integer', name: 'attempt', defaultValue: 0 },
    { type: 'date', name: 'nextRetryAt' },
    { type: 'string', name: 'errorCode' },
    { type: 'integer', name: 'chunkCount', defaultValue: 0 },
    { type: 'integer', name: 'completedBatches', defaultValue: 0 },
    { type: 'json', name: 'artifact', defaultValue: {} },
    { type: 'json', name: 'checkpoints', defaultValue: {} },
  ],
});
