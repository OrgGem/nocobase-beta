/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'fileSearchJobs',
  title: 'File search jobs',
  filterTargetKey: 'id',
  fields: [
    { type: 'uuid', name: 'workflowRunId', autoFill: false, index: true },
    { type: 'bigInt', name: 'executionId' },
    {
      type: 'belongsTo',
      name: 'document',
      target: 'fileSearchDocuments',
      foreignKey: 'documentId',
      onDelete: 'CASCADE',
    },
    { type: 'bigInt', name: 'documentId', index: true },
    { type: 'string', name: 'action', defaultValue: 'index', index: true },
    { type: 'string', name: 'status', defaultValue: 'queued', index: true },
    { type: 'integer', name: 'priority', defaultValue: 0 },
    { type: 'integer', name: 'attempts', defaultValue: 0 },
    { type: 'date', name: 'queuedAt' },
    { type: 'date', name: 'startedAt' },
    { type: 'date', name: 'finishedAt' },
    { type: 'string', name: 'workerId' },
    { type: 'text', name: 'errorMessage' },
  ],
});
