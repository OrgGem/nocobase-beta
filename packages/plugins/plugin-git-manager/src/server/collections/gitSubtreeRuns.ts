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
  name: 'gitSubtreeRuns',
  title: 'Git Subtree Runs',
  autoGenId: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    {
      type: 'belongsTo',
      name: 'config',
      target: 'gitSubtreeConfigs',
      foreignKey: 'configId',
      onDelete: 'CASCADE',
    },
    { type: 'string', name: 'policy', allowNull: false },
    { type: 'string', name: 'executionMode', allowNull: false, defaultValue: 'workflow' },
    { type: 'boolean', name: 'push', allowNull: false, defaultValue: true },
    { type: 'string', name: 'expectedTargetSha' },
    { type: 'string', name: 'sourceSha' },
    { type: 'string', name: 'splitSha' },
    { type: 'string', name: 'targetBeforeSha' },
    { type: 'string', name: 'candidateAfterSha' },
    { type: 'string', name: 'targetAfterSha' },
    { type: 'string', name: 'relationship' },
    { type: 'boolean', name: 'approvalRequired', allowNull: false, defaultValue: false },
    { type: 'json', name: 'approverIds' },
    { type: 'bigInt', name: 'approvedById' },
    { type: 'date', name: 'approvedAt' },
    { type: 'bigInt', name: 'workflowId' },
    { type: 'string', name: 'workflowKey' },
    { type: 'bigInt', name: 'executionId' },
    { type: 'bigInt', name: 'prepareJobId' },
    { type: 'bigInt', name: 'publishJobId' },
    { type: 'string', name: 'status', allowNull: false, defaultValue: 'queued' },
    { type: 'date', name: 'startedAt' },
    { type: 'date', name: 'finishedAt' },
    { type: 'text', name: 'output' },
    { type: 'text', name: 'error' },
    { type: 'bigInt', name: 'triggeredById' },
  ],
});
