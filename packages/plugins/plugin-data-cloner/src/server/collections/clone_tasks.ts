// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'clone_tasks',
  fields: [
    { type: 'bigInt', name: 'id', primaryKey: true, autoIncrement: true },
    { type: 'string', name: 'source_datasource_key', required: true },
    { type: 'string', name: 'target_datasource_key', required: true },
    {
      type: 'string',
      name: 'status',
      defaultValue: 'ready',
    },
    { type: 'integer', name: 'chunk_size', defaultValue: 1000 },
    { type: 'integer', name: 'total_tables', defaultValue: 0 },
    { type: 'integer', name: 'completed_tables', defaultValue: 0 },
    { type: 'bigInt', name: 'workflow_id' },
    { type: 'bigInt', name: 'execution_id' },
    { type: 'bigInt', name: 'active_run_id' },
  ],
});
