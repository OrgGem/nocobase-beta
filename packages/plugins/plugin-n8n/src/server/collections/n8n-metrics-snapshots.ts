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
  name: 'n8nMetricsSnapshots',
  title: 'n8n Metrics Snapshots',
  indexes: [{ fields: ['instanceId', 'timestamp'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'instanceId', type: 'bigInt' },
    { name: 'timestamp', type: 'date' },
    { name: 'cpu', type: 'float' },
    { name: 'cpuRate', type: 'float' },
    { name: 'memoryRss', type: 'float' },
    { name: 'heapUsed', type: 'float' },
    { name: 'heapTotal', type: 'float' },
    { name: 'externalMemory', type: 'float' },
    { name: 'openFds', type: 'float' },
    { name: 'eventLoopLag', type: 'float' },
    { name: 'eventLoopP99', type: 'float' },
    { name: 'activeHandles', type: 'float' },
    { name: 'activeRequests', type: 'float' },
    { name: 'queueWaiting', type: 'float' },
    { name: 'queueActive', type: 'float' },
    { name: 'queueCompleted', type: 'float' },
    { name: 'queueFailed', type: 'float' },
    { name: 'queueThroughput', type: 'float' },
    { name: 'queueFailRate', type: 'float' },
    { name: 'activeWorkflows', type: 'float' },
    { name: 'workflowExecCount', type: 'float' },
    { name: 'workflowExecFailedCount', type: 'float' },
    { name: 'workflowExecDurationSum', type: 'float' },
    { name: 'workflowExecRate', type: 'float' },
    { name: 'workflowFailRate', type: 'float' },
    { name: 'httpRequestsTotal', type: 'float' },
    { name: 'httpErrorsTotal', type: 'float' },
    { name: 'httpRequestRate', type: 'float' },
    { name: 'httpErrorRate', type: 'float' },
    { name: 'aiToolCallsTotal', type: 'float' },
    { name: 'aiTokensTotal', type: 'float' },
    { name: 'aiCostUsdTotal', type: 'float' },
    { name: 'aiActiveRuns', type: 'float' },
    { name: 'healthStatus', type: 'string', length: 20 },
    { name: 'healthLatency', type: 'float' },
    { name: 'previewStatus', type: 'string', length: 20 },
    { name: 'previewLatency', type: 'float' },
    { name: 'createdAt', type: 'date' },
  ],
} as CollectionOptions;
