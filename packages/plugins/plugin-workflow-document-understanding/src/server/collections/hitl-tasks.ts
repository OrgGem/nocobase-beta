// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'doc_understanding_hitl_tasks',
  title: 'Document Understanding HITL Tasks',
  filterTargetKey: 'id',
  fields: [
    { type: 'bigInt', name: 'id', autoIncrement: true, primaryKey: true },
    { type: 'belongsTo', name: 'job', target: 'jobs', foreignKey: 'jobId', onDelete: 'CASCADE' },
    { type: 'belongsTo', name: 'user', target: 'users', foreignKey: 'userId', onDelete: 'CASCADE' },
    { type: 'belongsTo', name: 'execution', target: 'executions', foreignKey: 'executionId', onDelete: 'CASCADE' },
    { type: 'belongsTo', name: 'node', target: 'flow_nodes', foreignKey: 'nodeId', onDelete: 'SET NULL' },
    { type: 'belongsTo', name: 'workflow', target: 'workflows', foreignKey: 'workflowId', onDelete: 'CASCADE' },
    { type: 'string', name: 'workflowKey', length: 100 },
    { type: 'string', name: 'operationId', length: 64 },
    { type: 'string', name: 'tenantId', length: 100 },
    { type: 'string', name: 'businessId', length: 100 },
    { type: 'string', name: 'action', length: 100 },
    { type: 'string', name: 'waitId', length: 128 },
    { type: 'string', name: 'title', length: 255 },
    { type: 'text', name: 'prompt' },
    { type: 'json', name: 'inputSchema' },
    { type: 'json', name: 'previewData' },
    { type: 'integer', name: 'status', defaultValue: 0 },
    { type: 'json', name: 'result' },
  ],
  indexes: [
    { fields: ['userId', 'status'] },
    { fields: ['operationId', 'status'] },
    { fields: ['executionId'] },
    { fields: ['jobId'] },
  ],
});
