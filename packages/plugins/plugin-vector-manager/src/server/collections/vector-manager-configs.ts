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
  name: 'vectorManagerConfigs',
  hidden: true,
  autoGenId: false,
  timestamps: false,
  fields: [
    { type: 'string', name: 'requestId', primaryKey: true },
    { type: 'integer', name: 'revision', allowNull: false, unique: true },
    { type: 'string', name: 'actor', allowNull: false },
    { type: 'string', name: 'operation', allowNull: false },
    { type: 'string', name: 'baseHash', allowNull: false },
    { type: 'string', name: 'hash', allowNull: false },
    { type: 'text', name: 'yaml', allowNull: false },
    { type: 'string', name: 'status', allowNull: false },
    { type: 'date', name: 'createdAt', allowNull: false },
  ],
  indexes: [{ fields: ['revision'], unique: true }, { fields: ['createdAt'] }],
});
