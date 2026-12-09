// SPDX-License-Identifier: Apache-2.0
import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'doc_understanding_flow_drafts',
  fields: [
    { type: 'bigInt', name: 'pipelineId', unique: true },
    { type: 'integer', name: 'version', defaultValue: 0 },
    { type: 'json', name: 'definition' },
  ],
} as CollectionOptions;
