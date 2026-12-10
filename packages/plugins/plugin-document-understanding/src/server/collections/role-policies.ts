// SPDX-License-Identifier: Apache-2.0

import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'doc_understanding_role_policies',
  fields: [
    { type: 'string', name: 'roleName', unique: true },
    { type: 'boolean', name: 'enabled', defaultValue: false },
    { type: 'string', name: 'tenantId', length: 100 },
    { type: 'string', name: 'description', length: 500 },
    { type: 'json', name: 'allowedBusinesses', defaultValue: [] },
    { type: 'json', name: 'allowedActions', defaultValue: [] },
    { type: 'json', name: 'allowedPipelineIds', defaultValue: [] },
    { type: 'json', name: 'requestDefaults', defaultValue: {} },
    { type: 'json', name: 'lockedFields', defaultValue: [] },
  ],
} satisfies CollectionOptions;
