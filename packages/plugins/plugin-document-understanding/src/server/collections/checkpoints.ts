// SPDX-License-Identifier: Apache-2.0

import { CollectionOptions } from '@nocobase/database';

export default {
  name: 'doc_understanding_checkpoints',
  title: 'Document Understanding Workflow Checkpoints',
  fields: [
    { type: 'string', name: 'scopeType', length: 32 },
    { type: 'string', name: 'scopeId', length: 128 },
    { type: 'string', name: 'stepKey', length: 64 },
    { type: 'string', name: 'executionId', length: 64 },
    { type: 'string', name: 'jobId', length: 64 },
    { type: 'string', name: 'status', length: 32, defaultValue: 'pending' },
    { type: 'string', name: 'ownerToken', length: 128 },
    { type: 'json', name: 'payload' },
    { type: 'date', name: 'leaseExpiresAt' },
  ],
  indexes: [
    {
      fields: ['scopeType', 'scopeId', 'stepKey'],
      unique: true,
    },
    {
      fields: ['executionId'],
    },
    {
      fields: ['status'],
    },
  ],
} as CollectionOptions;
