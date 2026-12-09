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
  name: 'doc_understanding_pipelines',
  title: 'Document Pipelines',
  fields: [
    { type: 'string', name: 'name', unique: true, length: 200 },
    { type: 'text', name: 'description' },
    { type: 'json', name: 'inputSchema' },
    { type: 'json', name: 'outputMapping' },
    { type: 'string', name: 'workflowType', length: 64 },
    { type: 'string', name: 'workflowKey', length: 120 },
    { type: 'boolean', name: 'enabled', defaultValue: true },
    { type: 'bigInt', name: 'activeRevisionId' },
    {
      type: 'hasMany',
      name: 'steps',
      target: 'doc_understanding_pipeline_steps',
      foreignKey: 'pipelineId',
    },
  ],
} as CollectionOptions;
