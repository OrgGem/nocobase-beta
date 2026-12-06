/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_TENANT_MIGRATION_STATES_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_TENANT_MIGRATION_STATES_COLLECTION,
  title: 'Test Tenant Store Migration Checkpoints',
  indexes: [{ fields: ['tenantId', 'collectionName'], unique: true }, { fields: ['status'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'targetSchema', type: 'string', length: 64, allowNull: false },
    { name: 'collectionName', type: 'string', length: 64, allowNull: false },
    { name: 'status', type: 'string', length: 32, defaultValue: 'pending' },
    { name: 'lastCopiedId', type: 'bigInt', defaultValue: 0 },
    { name: 'sourceCount', type: 'integer', defaultValue: 0 },
    { name: 'targetVerifiedCount', type: 'integer', defaultValue: 0 },
    { name: 'verifiedSourceIds', type: 'json' },
    { name: 'conflictDetail', type: 'json' },
    { name: 'verifiedAt', type: 'date' },
    { name: 'cleanedAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
