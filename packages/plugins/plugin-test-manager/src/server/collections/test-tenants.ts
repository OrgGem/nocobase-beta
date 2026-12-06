/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_TENANTS_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_TENANTS_COLLECTION,
  title: 'Test Tenants',
  indexes: [{ fields: ['key'], unique: true }, { fields: ['portainerPipelineId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'key', type: 'string', length: 64, allowNull: false },
    { name: 'name', type: 'string', length: 128, allowNull: false },
    { name: 'description', type: 'text' },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'isolationMode', type: 'string', length: 32, defaultValue: 'postgres_schema' },
    { name: 'sourceConnectionKey', type: 'string', length: 128 },
    { name: 'dataSourceKey', type: 'string', length: 128 },
    { name: 'postgresDatabase', type: 'string', length: 128 },
    { name: 'postgresSchema', type: 'string', length: 64, allowNull: false },
    { name: 'ddlSql', type: 'text' },
    { name: 'schemaInitialized', type: 'boolean', defaultValue: false },
    { name: 'externalStoreVerified', type: 'boolean', defaultValue: false },
    { name: 'lastSchemaSyncAt', type: 'date' },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'gitBranch', type: 'string', length: 255 },
    { name: 'portainerPipelineId', type: 'bigInt' },
    { name: 'autoRunOnDeploy', type: 'boolean', defaultValue: true },
    { name: 'autoRunSuiteTags', type: 'json' },
    { name: 'ephemeralSchemaPerRun', type: 'boolean', defaultValue: false },
    { name: 'autoDiscoverCases', type: 'boolean', defaultValue: true },
    { name: 'cancelSupersededRuns', type: 'boolean', defaultValue: true },
    { name: 'flakyAutoRetryCount', type: 'integer', defaultValue: 0 },
    { name: 'targetBaseUrl', type: 'string', length: 512 },
    { name: 'executionWorkflowKey', type: 'string', length: 128 },
    { name: 'runnerWebhookUrl', type: 'string', length: 512 },
    { name: 'playwrightPortainerInstanceId', type: 'bigInt' },
    { name: 'playwrightEndpointId', type: 'bigInt' },
    { name: 'playwrightStackId', type: 'bigInt' },
    { name: 'playwrightWaitMode', type: 'string', length: 32, defaultValue: 'callback' },
    { name: 'qaInstanceId', type: 'bigInt' },
    { name: 'qaEndpointId', type: 'bigInt' },
    { name: 'qaStackId', type: 'bigInt' },
    { name: 'qaAppServices', type: 'json' },
    { name: 'callbackToken', type: 'text' },
    { name: 'allowedRoles', type: 'json' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
