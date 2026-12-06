/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_CASES_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_CASES_COLLECTION,
  title: 'Test Cases',
  indexes: [{ fields: ['tenantId', 'code'], unique: true }, { fields: ['suiteId'] }, { fields: ['datasetId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'suiteId', type: 'bigInt', allowNull: false },
    { name: 'datasetId', type: 'bigInt' },
    { name: 'code', type: 'string', length: 200, allowNull: false },
    { name: 'title', type: 'string', length: 255, allowNull: false },
    { name: 'runnerMode', type: 'string', length: 32 },
    { name: 'endpointPath', type: 'string', length: 512 },
    { name: 'httpMethod', type: 'string', length: 16, defaultValue: 'POST' },
    { name: 'playwrightGrep', type: 'string', length: 255 },
    { name: 'smokeSteps', type: 'json' },
    { name: 'requiredLayers', type: 'json' },
    { name: 'autoDiscovered', type: 'boolean', defaultValue: false },
    { name: 'tags', type: 'json' },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'sortOrder', type: 'integer', defaultValue: 0 },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
