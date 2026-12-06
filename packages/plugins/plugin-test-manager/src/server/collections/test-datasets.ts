/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_DATASETS_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_DATASETS_COLLECTION,
  title: 'Test Datasets',
  indexes: [{ fields: ['tenantId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'name', type: 'string', length: 255, allowNull: false },
    { name: 'description', type: 'text' },
    { name: 'seedTables', type: 'json' },
    { name: 'seedSql', type: 'text' },
    { name: 'inputPayload', type: 'json' },
    { name: 'expectedOutput', type: 'json' },
    { name: 'expectedDbState', type: 'json' },
    { name: 'diffRules', type: 'json' },
    { name: 'baselineVersion', type: 'integer', defaultValue: 1 },
    { name: 'lastApprovedBy', type: 'string', length: 128 },
    { name: 'lastApprovedAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
