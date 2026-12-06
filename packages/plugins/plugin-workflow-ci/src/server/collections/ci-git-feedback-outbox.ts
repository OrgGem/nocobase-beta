/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { CI_GIT_FEEDBACK_OUTBOX_COLLECTION } from '../../shared/constants';

export default {
  name: CI_GIT_FEEDBACK_OUTBOX_COLLECTION,
  title: 'CI Git Feedback Outbox',
  indexes: [{ fields: ['status', 'nextRetryAt'] }, { fields: ['gateRunId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'gateRunId', type: 'bigInt', allowNull: false },
    { name: 'pipelineId', type: 'bigInt', allowNull: false },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'kind', type: 'string', length: 32, allowNull: false },
    { name: 'payload', type: 'json', allowNull: false },
    { name: 'status', type: 'string', length: 32, defaultValue: 'pending' },
    { name: 'attempts', type: 'integer', defaultValue: 0 },
    { name: 'nextRetryAt', type: 'date' },
    { name: 'lastError', type: 'text' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
