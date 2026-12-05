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
  name: 'vectorManagerSettings',
  hidden: true,
  autoGenId: false,
  fields: [
    { type: 'string', name: 'id', primaryKey: true },
    // Legacy 0.2.0 controller fields retained untouched for rollback safety during cutover.
    { type: 'text', name: 'url' },
    { type: 'text', name: 'encryptedToken', hidden: true },
    // Direct Vector 0.3.0 endpoints and machine ingest credential.
    { type: 'text', name: 'apiUrl' },
    { type: 'text', name: 'metricsUrl' },
    { type: 'text', name: 'encryptedIngestToken', hidden: true },
    { type: 'integer', name: 'retentionDays' },
    { type: 'date', name: 'retentionRunAt' },
    { type: 'integer', name: 'revision', defaultValue: 0 },
    { type: 'string', name: 'updatedBy' },
  ],
});
