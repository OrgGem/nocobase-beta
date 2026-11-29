/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

// Only non-sensitive identifiers are copied into native workflow execution context.
export default defineCollection({
  name: 'aiKnowledgeBaseVectorizationRequests',
  fields: [
    { type: 'uid', name: 'id', primaryKey: true },
    { type: 'string', name: 'runId', index: true },
    { type: 'integer', name: 'attempt' },
    { type: 'string', name: 'workflowId' },
  ],
});
