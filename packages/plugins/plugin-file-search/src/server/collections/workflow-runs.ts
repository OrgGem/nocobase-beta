/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import { RUNS_COLLECTION } from '../../shared/workflow';

export default defineCollection({
  name: RUNS_COLLECTION,
  shared: true,
  autoGenId: false,
  timestamps: true,
  fields: [
    { name: 'id', type: 'uuid', primaryKey: true },
    { name: 'targetId', type: 'string', index: true },
    { name: 'input', type: 'json' },
    { name: 'workflowKey', type: 'string', index: true },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'executionId', type: 'bigInt', index: true },
    { name: 'jobId', type: 'bigInt' },
    { name: 'state', type: 'string', defaultValue: 'queued', index: true },
    { name: 'leaseToken', type: 'string' },
    { name: 'leaseUntil', type: 'date' },
  ],
});
