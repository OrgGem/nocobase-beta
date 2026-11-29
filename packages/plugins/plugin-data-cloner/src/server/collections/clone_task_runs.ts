// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'clone_task_runs',
  indexes: [{ fields: ['state', 'id'] }, { fields: ['task_id'] }],
  fields: [
    { type: 'bigInt', name: 'id', primaryKey: true, autoIncrement: true },
    { type: 'bigInt', name: 'task_id', required: true },
    { type: 'bigInt', name: 'workflow_id' },
    { type: 'string', name: 'workflow_key' },
    { type: 'bigInt', name: 'execution_id' },
    { type: 'integer', name: 'chunk_size', defaultValue: 1000 },
    { type: 'string', name: 'state', defaultValue: 'queued' },
  ],
});
