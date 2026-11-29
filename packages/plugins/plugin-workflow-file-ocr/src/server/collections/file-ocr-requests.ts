/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
export default defineCollection({
  name: 'fileOcrRequests',
  dumpRules: 'required',
  indexes: [{ fields: ['state', 'id'] }, { fields: ['attachmentId'] }],
  fields: [
    { type: 'bigInt', name: 'attachmentId' },
    { type: 'bigInt', name: 'workflowId' },
    { type: 'string', name: 'workflowKey' },
    { type: 'bigInt', name: 'executionId' },
    { type: 'string', name: 'state', defaultValue: 'queued' },
    { type: 'text', name: 'source' },
  ],
});
