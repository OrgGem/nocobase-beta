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
  name: 'vectorManagerLogs',
  hidden: true,
  autoGenId: false,
  timestamps: false,
  fields: [
    { type: 'bigInt', name: 'id', primaryKey: true, autoIncrement: true },
    { type: 'string', name: 'connectionId', allowNull: false, defaultValue: 'default' },
    { type: 'string', name: 'environment', allowNull: false, defaultValue: 'production' },
    { type: 'string', name: 'eventId', allowNull: false, unique: true },
    { type: 'date', name: 'timestamp', allowNull: false },
    { type: 'date', name: 'receivedAt', allowNull: false },
    { type: 'string', name: 'container', allowNull: false, defaultValue: '' },
    { type: 'string', name: 'service', allowNull: false, defaultValue: '' },
    { type: 'string', name: 'level', allowNull: false, defaultValue: 'unknown' },
    { type: 'string', name: 'stream', allowNull: false, defaultValue: 'stdout' },
    { type: 'text', name: 'message', allowNull: false },
    { type: 'json', name: 'metadata', allowNull: false, defaultValue: {} },
  ],
  indexes: [
    { fields: ['eventId'], unique: true },
    { fields: ['timestamp', 'id'] },
    { fields: ['connectionId', 'timestamp', 'id'] },
    { fields: ['environment', 'timestamp', 'id'] },
    { fields: ['receivedAt'] },
    { fields: ['service', 'timestamp'] },
    { fields: ['level', 'timestamp'] },
  ],
});
