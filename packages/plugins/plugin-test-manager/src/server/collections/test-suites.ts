/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_SUITES_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_SUITES_COLLECTION,
  title: 'Test Suites',
  indexes: [{ fields: ['tenantId', 'key'], unique: true }, { fields: ['tenantId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'key', type: 'string', length: 128, allowNull: false },
    { name: 'name', type: 'string', length: 255, allowNull: false },
    { name: 'kind', type: 'string', length: 32, defaultValue: 'api' },
    { name: 'runnerMode', type: 'string', length: 32, defaultValue: 'workflow_dispatch' },
    { name: 'executionWorkflowKey', type: 'string', length: 128 },
    { name: 'runnerWebhookUrl', type: 'string', length: 512 },
    { name: 'gitFilePath', type: 'string', length: 512 },
    { name: 'tags', type: 'json' },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'description', type: 'text' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
