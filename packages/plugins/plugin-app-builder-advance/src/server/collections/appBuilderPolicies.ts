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
  name: 'appBuilderPolicies',
  dataCategory: 'system',
  shared: false,
  autoGenId: false,
  dumpRules: 'required',
  fields: [
    { name: 'id', type: 'string', primaryKey: true },
    { name: 'role', type: 'string' },
    { name: 'operation', type: 'string' },
    { name: 'mode', type: 'string' },
  ],
  indexes: [{ unique: true, fields: ['role', 'operation'] }],
});
