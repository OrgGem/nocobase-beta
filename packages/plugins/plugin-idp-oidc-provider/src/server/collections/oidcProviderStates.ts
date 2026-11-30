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
  name: 'oidcProviderStates',
  migrationRules: ['schema-only'],
  indexes: [
    { unique: true, fields: ['model', 'oidcId'] },
    { fields: ['uid'] },
    { fields: ['grantId'] },
    { fields: ['clientId'] },
    { fields: ['accountId'] },
    { fields: ['expiresAt'] },
  ],
  fields: [
    { type: 'string', name: 'model', allowNull: false },
    { type: 'string', name: 'oidcId', allowNull: false },
    { type: 'text', name: 'payload', allowNull: false, hidden: true },
    { type: 'string', name: 'uid' },
    { type: 'string', name: 'grantId' },
    { type: 'string', name: 'clientId' },
    { type: 'string', name: 'accountId' },
    { type: 'bigInt', name: 'expiresAt' },
    { type: 'bigInt', name: 'consumedAt' },
  ],
});
