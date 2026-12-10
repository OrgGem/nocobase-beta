/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'testQaStackLeases',
  autoGenId: false,
  timestamps: false,
  fields: [
    { name: 'leaseKey', type: 'string', length: 128, primaryKey: true },
    { name: 'ownerRunId', type: 'bigInt', allowNull: false },
    { name: 'expiresAt', type: 'date', allowNull: false },
  ],
  indexes: [{ fields: ['ownerRunId'] }],
} as CollectionOptions;
