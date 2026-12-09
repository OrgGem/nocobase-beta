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
  name: 'vectorManagerConnections',
  hidden: true,
  autoGenId: false,
  timestamps: false,
  fields: [
    { type: 'string', name: 'id', primaryKey: true },
    { type: 'string', name: 'name', allowNull: false },
    { type: 'string', name: 'environment', allowNull: false, defaultValue: 'production' },
    { type: 'string', name: 'mode', allowNull: false, defaultValue: 'direct' },
    { type: 'text', name: 'apiUrl' },
    { type: 'text', name: 'metricsUrl' },
    { type: 'text', name: 'encryptedIngestToken', hidden: true },
    { type: 'string', name: 'tokenHash', hidden: true },
    { type: 'integer', name: 'retentionDays', defaultValue: 7 },
    { type: 'boolean', name: 'enabled', allowNull: false, defaultValue: true },
    { type: 'integer', name: 'publishedRevision' },
    { type: 'string', name: 'publishedHash' },
    { type: 'string', name: 'reportedHash' },
    { type: 'string', name: 'reportedVectorVersion' },
    { type: 'string', name: 'syncStatus', allowNull: false, defaultValue: 'never' },
    { type: 'date', name: 'lastHeartbeatAt' },
    { type: 'date', name: 'lastIngestAt' },
    { type: 'text', name: 'lastSyncError' },
    { type: 'integer', name: 'revision', allowNull: false, defaultValue: 0 },
    { type: 'string', name: 'updatedBy' },
    { type: 'date', name: 'createdAt' },
    { type: 'date', name: 'updatedAt' },
  ],
  indexes: [{ fields: ['environment'] }, { fields: ['tokenHash'] }],
});
