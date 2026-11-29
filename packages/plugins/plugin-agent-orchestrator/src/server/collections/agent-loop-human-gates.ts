// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'agentLoopHumanGates',
  title: 'Agent Loop Human Gates',
  fields: [
    { name: 'id', type: 'bigInt', primaryKey: true, autoIncrement: true },
    { name: 'gateKey', type: 'string', length: 200, allowNull: false, unique: true },
    { name: 'kind', type: 'string', length: 40, allowNull: false },
    { name: 'runId', type: 'bigInt', allowNull: false },
    { name: 'run', type: 'belongsTo', target: 'agentLoopRuns', foreignKey: 'runId', allowNull: false },
    { name: 'approvalId', type: 'bigInt', allowNull: true },
    { name: 'approval', type: 'belongsTo', target: 'agentLoopActionApprovals', foreignKey: 'approvalId' },
    { name: 'workflowKey', type: 'string', length: 120 },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'workflowExecutionId', type: 'bigInt', unique: true },
    { name: 'assigneeIds', type: 'json', defaultValue: [] },
    { name: 'title', type: 'string', length: 300 },
    { name: 'settledDecision', type: 'string', length: 40 },
    { name: 'settledById', type: 'bigInt' },
    { name: 'workflowCompletedAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
  indexes: [
    { unique: true, fields: ['gateKey'] },
    { fields: ['runId', 'workflowCompletedAt'] },
    { fields: ['workflowCompletedAt', 'id'] },
    { fields: ['approvalId'] },
  ],
});
