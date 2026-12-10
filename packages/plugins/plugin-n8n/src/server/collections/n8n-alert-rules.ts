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
  name: 'n8nAlertRules',
  title: 'n8n Alert Rules',
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'name', type: 'string', length: 200 },
    { name: 'instanceId', type: 'bigInt' },
    { name: 'instance', type: 'belongsTo', target: 'n8nInstances', foreignKey: 'instanceId' },
    { name: 'metric', type: 'string', length: 50 },
    { name: 'operator', type: 'string', length: 5 },
    { name: 'threshold', type: 'float' },
    { name: 'windowMinutes', type: 'integer', defaultValue: 60 },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'notifyChannel', type: 'string', length: 20, defaultValue: 'log' },
    { name: 'webhookUrl', type: 'string', length: 500 },
    { name: 'severity', type: 'string', length: 20, defaultValue: 'warning' },
    { name: 'status', type: 'string', length: 20, defaultValue: 'ok' },
    { name: 'lastValue', type: 'float' },
    { name: 'lastTriggeredAt', type: 'date' },
    { name: 'lastResolvedAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
