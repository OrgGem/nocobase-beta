// SPDX-License-Identifier: Apache-2.0

import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'skillInstallRequests',
  fields: [
    { name: 'workflowCompletedAt', type: 'date' },
    { name: 'id', type: 'bigInt', primaryKey: true, autoIncrement: true },
    { name: 'originExecutionId', type: 'bigInt', unique: true },
    { name: 'workflowKey', type: 'string' },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'workflowExecutionId', type: 'bigInt', unique: true },
    { name: 'manifest', type: 'json' },
    { name: 'packageKey', type: 'string' },
    { name: 'packageDigest', type: 'string' },
    { name: 'fingerprint', type: 'string' },
    { name: 'expectedSkillDigest', type: 'string' },
    { name: 'requestedById', type: 'bigInt' },
    { name: 'installedSkillId', type: 'bigInt' },
    { name: 'createdAt', type: 'date' },
  ],
  indexes: [{ fields: ['workflowCompletedAt', 'id'] }],
} as CollectionOptions;
