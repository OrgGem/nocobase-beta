/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';

export default {
  name: 'n8nAlertEvents',
  title: 'n8n Alert Events',
  indexes: [{ fields: ['instanceId', 'triggeredAt'] }, { fields: ['ruleId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'ruleId', type: 'bigInt' },
    { name: 'instanceId', type: 'bigInt' },
    { name: 'ruleName', type: 'string', length: 200 },
    { name: 'severity', type: 'string', length: 20, defaultValue: 'warning' },
    { name: 'eventType', type: 'string', length: 20, defaultValue: 'firing' },
    { name: 'metric', type: 'string', length: 60 },
    { name: 'operator', type: 'string', length: 10 },
    { name: 'threshold', type: 'float' },
    { name: 'measuredValue', type: 'float' },
    { name: 'notifyChannel', type: 'string', length: 20 },
    { name: 'deliveryStatus', type: 'string', length: 20, defaultValue: 'logged' },
    { name: 'message', type: 'text' },
    { name: 'triggeredAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
  ],
} as CollectionOptions;
