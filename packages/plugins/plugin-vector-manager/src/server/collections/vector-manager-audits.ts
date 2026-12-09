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
  name: 'vectorManagerAudits',
  hidden: true,
  autoGenId: false,
  timestamps: false,
  fields: [
    { type: 'string', name: 'requestId', primaryKey: true },
    { type: 'string', name: 'connectionId', allowNull: false, defaultValue: 'default' },
    { type: 'string', name: 'actor', allowNull: false },
    { type: 'string', name: 'operation', allowNull: false },
    { type: 'string', name: 'status', allowNull: false },
    { type: 'text', name: 'detail' },
    { type: 'date', name: 'createdAt', allowNull: false },
  ],
  indexes: [{ fields: ['connectionId', 'createdAt'] }, { fields: ['createdAt'] }],
});
