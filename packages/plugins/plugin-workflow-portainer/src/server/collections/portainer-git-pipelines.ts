/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import {
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC,
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_POLL_INTERVAL_SEC,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  DEFAULT_TIMEOUT_MS,
  PORTAINER_GIT_PIPELINES_COLLECTION,
} from '../../shared/constants';

export default {
  name: PORTAINER_GIT_PIPELINES_COLLECTION,
  title: 'Portainer Git Build & Deploy Pipelines',
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'name', type: 'string', length: 200 },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'branch', type: 'string', length: 255 },
    { name: 'pollIntervalSec', type: 'integer', defaultValue: DEFAULT_POLL_INTERVAL_SEC },
    { name: 'lastKnownSha', type: 'string', length: 64 },
    { name: 'lastCheckedAt', type: 'date' },
    { name: 'lastCheckError', type: 'text' },
    { name: 'injectGitEnv', type: 'boolean', defaultValue: true },
    { name: 'imageTagEnvName', type: 'string', length: 128, defaultValue: 'IMAGE_TAG' },
    { name: 'imageTagTemplate', type: 'string', length: 255, defaultValue: '{{shortSha}}' },
    { name: 'buildInstanceId', type: 'bigInt' },
    { name: 'buildEndpointId', type: 'integer' },
    { name: 'buildStackId', type: 'integer' },
    { name: 'buildStackName', type: 'string', length: 200 },
    { name: 'buildGitReference', type: 'string', length: 255 },
    { name: 'buildRepullImage', type: 'boolean', defaultValue: true },
    { name: 'buildPrune', type: 'boolean', defaultValue: false },
    { name: 'buildWaitMode', type: 'string', length: 32, defaultValue: 'settlement' },
    { name: 'buildEnvText', type: 'text' },
    { name: 'buildTimeoutMs', type: 'integer', defaultValue: DEFAULT_BUILD_TIMEOUT_MS },
    { name: 'deployEnabled', type: 'boolean', defaultValue: false },
    { name: 'deployInstanceId', type: 'bigInt' },
    { name: 'deployEndpointId', type: 'integer' },
    { name: 'deployStackId', type: 'integer' },
    { name: 'deployStackName', type: 'string', length: 200 },
    { name: 'deployGitReference', type: 'string', length: 255 },
    { name: 'deployRepullImage', type: 'boolean', defaultValue: true },
    { name: 'deployPrune', type: 'boolean', defaultValue: false },
    { name: 'deployEnvText', type: 'text' },
    { name: 'deployTimeoutMs', type: 'integer', defaultValue: DEFAULT_TIMEOUT_MS },
    { name: 'deployWaitCooldown', type: 'boolean', defaultValue: true },
    { name: 'deployCooldownBufferSec', type: 'integer', defaultValue: DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC },
    { name: 'imageRepoFilter', type: 'string', length: 500 },
    { name: 'imageCleanupEnabled', type: 'boolean', defaultValue: false },
    { name: 'imageKeepCount', type: 'integer', defaultValue: DEFAULT_IMAGE_KEEP_COUNT },
    { name: 'imageMaxAgeDays', type: 'integer', defaultValue: DEFAULT_IMAGE_MAX_AGE_DAYS },
    { name: 'imageProtectedTags', type: 'string', length: 500, defaultValue: DEFAULT_PROTECTED_IMAGE_TAGS },
    { name: 'imagePruneDangling', type: 'boolean', defaultValue: true },
    { name: 'imagePruneBuildCache', type: 'boolean', defaultValue: false },
    { name: 'lastRunId', type: 'bigInt' },
    { name: 'lastRunState', type: 'string', length: 32 },
    { name: 'lastRunAt', type: 'date' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
