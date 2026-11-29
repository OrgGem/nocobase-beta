// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';
import { BUILD_UI_TEMPLATE_RUNS_COLLECTION } from '../../shared/constants';

export default defineCollection({
  name: BUILD_UI_TEMPLATE_RUNS_COLLECTION,
  hidden: true,
  shared: true,
  dumpRules: 'ephemeral',
  timestamps: true,
  fields: [
    {
      type: 'uid',
      name: 'id',
      primaryKey: true,
    },
    {
      type: 'string',
      name: 'spaceId',
    },
    {
      type: 'bigInt',
      name: 'workflowId',
    },
    {
      type: 'string',
      name: 'workflowKey',
    },
    {
      type: 'bigInt',
      name: 'executionId',
    },
    {
      type: 'bigInt',
      name: 'jobId',
    },
    {
      type: 'string',
      name: 'state',
      defaultValue: 'queued',
    },
    {
      type: 'string',
      name: 'templateUid',
    },
    {
      type: 'text',
      name: 'error',
    },
  ],
});
