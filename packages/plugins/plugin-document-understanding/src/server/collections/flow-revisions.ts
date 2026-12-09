// SPDX-License-Identifier: Apache-2.0
import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'doc_understanding_flow_revisions',
  fields: [
    { type: 'bigInt', name: 'pipelineId' },
    { type: 'string', name: 'contentHash', length: 64 },
    { type: 'json', name: 'definition' },
  ],
  indexes: [{ fields: ['pipelineId', 'contentHash'], unique: true }],
} as CollectionOptions;
