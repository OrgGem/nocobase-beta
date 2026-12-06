/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_DATASET_REVISIONS_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_DATASET_REVISIONS_COLLECTION,
  title: 'Test Dataset Baseline Revisions',
  indexes: [{ fields: ['tenantId', 'datasetId'] }, { fields: ['runId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'datasetId', type: 'bigInt', allowNull: false },
    { name: 'baselineVersion', type: 'integer', allowNull: false },
    { name: 'runId', type: 'bigInt' },
    { name: 'resultId', type: 'bigInt' },
    { name: 'gitCommitSha', type: 'string', length: 64 },
    { name: 'originalDiffHash', type: 'string', length: 128 },
    { name: 'previousExpectedOutput', type: 'json' },
    { name: 'newExpectedOutput', type: 'json' },
    { name: 'previousExpectedDbState', type: 'json' },
    { name: 'newExpectedDbState', type: 'json' },
    { name: 'approvedBy', type: 'string', length: 128 },
    { name: 'approvedByUserId', type: 'bigInt' },
    { name: 'approvedAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
