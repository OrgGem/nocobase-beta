/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { TEST_CASE_RESULTS_COLLECTION } from '../../shared/constants';

export default {
  name: TEST_CASE_RESULTS_COLLECTION,
  title: 'Test Case Results',
  indexes: [{ fields: ['runId'] }, { fields: ['tenantId'] }, { fields: ['caseId'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'runId', type: 'bigInt', allowNull: false },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'suiteId', type: 'bigInt', allowNull: false },
    { name: 'caseId', type: 'bigInt', allowNull: false },
    { name: 'datasetId', type: 'bigInt' },
    { name: 'caseCode', type: 'string', length: 200, allowNull: false },
    { name: 'caseTitle', type: 'string', length: 255, allowNull: false },
    { name: 'suiteKind', type: 'string', length: 32, defaultValue: 'e2e_ui' },
    { name: 'groupId', type: 'string', length: 128 },
    { name: 'attempt', type: 'integer', defaultValue: 1 },
    { name: 'reportId', type: 'string', length: 128 },
    { name: 'status', type: 'string', length: 32, defaultValue: 'skipped' },
    { name: 'durationMs', type: 'integer', defaultValue: 0 },
    { name: 'actualOutput', type: 'json' },
    { name: 'actualDbState', type: 'json' },
    { name: 'diffReport', type: 'json' },
    { name: 'artifacts', type: 'json' },
    { name: 'previousAttempts', type: 'json' },
    { name: 'errorMessage', type: 'text' },
    { name: 'stackTrace', type: 'text' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
