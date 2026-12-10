/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CollectionOptions } from '@nocobase/database';

export default {
  name: 'n8nInstances',
  title: 'n8n Instances',
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'name', type: 'string', length: 200 },
    { name: 'baseUrl', type: 'string', length: 500 },
    // hidden: omitted from every JSON response, including when n8nInstances is appended through a relation.
    { name: 'apiKey', type: 'text', hidden: true },
    { name: 'environment', type: 'string', length: 20, defaultValue: 'production' },
    { name: 'isDefault', type: 'boolean', defaultValue: false },
    { name: 'metricsEnabled', type: 'boolean', defaultValue: false },
    { name: 'internalUrl', type: 'string', length: 500 },
    { name: 'previewUrl', type: 'string', length: 500 },
    { name: 'previewInternalUrl', type: 'string', length: 500 },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
    { name: 'workers', type: 'json' },
    // Collector settings
    { name: 'collectEnabled', type: 'boolean', defaultValue: true },
    { name: 'collectIntervalSeconds', type: 'integer', defaultValue: 60 },
    { name: 'retentionDays', type: 'integer', defaultValue: 7 },
    // Collector state
    { name: 'lastCollectedAt', type: 'date' },
    { name: 'lastExecSyncAt', type: 'date' },
    { name: 'lastWorkflowSyncAt', type: 'date' },
    { name: 'lastHealthStatus', type: 'string', length: 20 },
    { name: 'lastHealthLatency', type: 'float' },
    { name: 'totalWorkflows', type: 'integer', defaultValue: 0 },
    { name: 'activeWorkflows', type: 'integer', defaultValue: 0 },
    { name: 'n8nVersion', type: 'string', length: 64 },
    { name: 'nodeVersion', type: 'string', length: 64 },
    { name: 'instanceRole', type: 'string', length: 32 },
    { name: 'edition', type: 'string', length: 32 },
    { name: 'lastPreviewStatus', type: 'string', length: 20 },
    { name: 'lastPreviewLatency', type: 'float' },
    { name: 'workerStatus', type: 'json' },
    { name: 'lastWorkerCheckAt', type: 'date' },
  ],
} as CollectionOptions;
