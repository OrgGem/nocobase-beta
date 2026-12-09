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
  name: 'doc_understanding_jobs',
  title: 'Document Pipeline Jobs',
  fields: [
    { type: 'string', name: 'roleName' },
    { type: 'string', name: 'authType' },
    { type: 'string', name: 'credentialFingerprint', length: 24 },
    {
      type: 'belongsTo',
      name: 'pipeline',
      target: 'doc_understanding_pipelines',
      foreignKey: 'pipelineId',
    },
    { type: 'string', name: 'submissionKey', length: 64, unique: true },
    { type: 'string', name: 'submissionHash', length: 64 },
    { type: 'bigInt', name: 'flowRevisionId' },
    { type: 'string', name: 'runMode', defaultValue: 'production' },
    { type: 'string', name: 'source', length: 40, defaultValue: 'pipeline' },
    { type: 'string', name: 'tenantId', length: 100, defaultValue: 'default' },
    { type: 'string', name: 'apiKeyPrefix', length: 32 },
    { type: 'string', name: 'correlationId', length: 128 },
    { type: 'string', name: 'businessId', length: 100 },
    { type: 'string', name: 'action', length: 100 },
    { type: 'string', name: 'variant', length: 100 },
    { type: 'string', name: 'engineMode', length: 30 },
    { type: 'string', name: 'status', length: 30, defaultValue: 'pending' },
    { type: 'json', name: 'input' },
    { type: 'integer', name: 'currentStep' },
    { type: 'json', name: 'stepResults' },
    { type: 'json', name: 'finalResult' },
    { type: 'text', name: 'error' },
    { type: 'json', name: 'warnings' },
    { type: 'json', name: 'timeline' },
    { type: 'json', name: 'externalTaskIds' },
    { type: 'string', name: 'operationId', length: 64 },
    { type: 'string', name: 'workflowType', length: 64 },
    { type: 'string', name: 'workflowKey', length: 100 },
    { type: 'string', name: 'workflowRevisionId', length: 64 },
    { type: 'string', name: 'executionId', length: 64 },
    { type: 'json', name: 'waitState' },
    { type: 'json', name: 'usage' },
    { type: 'date', name: 'startedAt' },
    { type: 'date', name: 'completedAt' },
    { type: 'string', name: 'ownedBy', length: 255 },
    { type: 'date', name: 'leaseExpiresAt' },
    {
      type: 'belongsTo',
      name: 'createdBy',
      target: 'users',
      foreignKey: 'createdById',
    },
  ],
  indexes: [
    { fields: ['status'] },
    { fields: ['source'] },
    { fields: ['tenantId'] },
    { fields: ['roleName'] },
    { fields: ['leaseExpiresAt'] },
    { fields: ['operationId'] },
    { fields: ['executionId'] },
  ],
} as CollectionOptions;
