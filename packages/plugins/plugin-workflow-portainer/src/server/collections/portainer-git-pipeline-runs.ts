/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { PORTAINER_GIT_PIPELINE_RUNS_COLLECTION } from '../../shared/constants';

export default {
  name: PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  title: 'Portainer Git Pipeline Runs',
  indexes: [{ fields: ['pipelineId'] }, { fields: ['state'] }],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'pipelineId', type: 'bigInt' },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'branch', type: 'string', length: 255 },
    { name: 'commitSha', type: 'string', length: 64 },
    { name: 'previousSha', type: 'string', length: 64 },
    { name: 'commitMessage', type: 'text' },
    { name: 'triggeredBy', type: 'string', length: 32 },
    { name: 'workflowId', type: 'bigInt' },
    { name: 'workflowKey', type: 'string', length: 128 },
    { name: 'executionId', type: 'bigInt' },
    { name: 'state', type: 'string', length: 32, defaultValue: 'queued' },
    { name: 'currentStage', type: 'string', length: 32, defaultValue: 'queued' },
    { name: 'deployEnabled', type: 'boolean', defaultValue: false },
    { name: 'appliedEnv', type: 'json' },
    { name: 'buildResult', type: 'json' },
    { name: 'deployResult', type: 'json' },
    { name: 'cleanupResult', type: 'json' },
    { name: 'logs', type: 'text' },
    { name: 'errorMessage', type: 'text' },
    { name: 'startedAt', type: 'date' },
    { name: 'finishedAt', type: 'date' },
    { name: 'durationMs', type: 'integer' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
