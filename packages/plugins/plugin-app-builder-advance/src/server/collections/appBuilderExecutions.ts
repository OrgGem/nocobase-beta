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
  name: 'appBuilderExecutions',
  dataCategory: 'system',
  shared: false,
  autoGenId: false,
  dumpRules: 'required',
  fields: [
    { name: 'id', type: 'string', primaryKey: true },
    { name: 'workflowKey', type: 'string' },
    { name: 'actor', type: 'json' },
    { name: 'sourceKey', type: 'json' },
    { name: 'graphHash', type: 'string' },
  ],
  indexes: [],
});
