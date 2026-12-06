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
  name: 'appBuilderPlans',
  dataCategory: 'runtime',
  shared: false,
  autoGenId: false,
  dumpRules: 'skipped',
  fields: [
    { name: 'id', type: 'string', primaryKey: true },
    { name: 'owner', type: 'string' },
    { name: 'appName', type: 'string' },
    { name: 'runToken', type: 'string' },
    { name: 'session', type: 'string' },
    { name: 'turn', type: 'string' },
    { name: 'roleHash', type: 'string' },
    { name: 'state', type: 'string' },
    { name: 'spec', type: 'json' },
    { name: 'results', type: 'json' },
    { name: 'artifact', type: 'json' },
    { name: 'expiresAt', type: 'date' },
    { name: 'lease', type: 'string' },
    { name: 'lastError', type: 'string' },
  ],
  indexes: [{ unique: true, fields: ['lease'] }],
});
