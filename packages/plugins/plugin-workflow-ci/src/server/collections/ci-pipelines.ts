/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { CollectionOptions } from '@nocobase/database';
import { CI_PIPELINES_COLLECTION } from '../../shared/constants';

export default {
  name: CI_PIPELINES_COLLECTION,
  title: 'CI Pipelines',
  indexes: [
    { fields: ['key'], unique: true },
    { fields: ['tenantId'] },
    { fields: ['gitRepositoryId'] },
    { fields: ['portainerPipelineId'] },
  ],
  fields: [
    { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
    { name: 'key', type: 'string', length: 64, allowNull: false },
    { name: 'name', type: 'string', length: 128, allowNull: false },
    { name: 'enabled', type: 'boolean', defaultValue: true },
    { name: 'tenantId', type: 'bigInt', allowNull: false },
    { name: 'gitRepositoryId', type: 'bigInt' },
    { name: 'branchPattern', type: 'string', length: 255, defaultValue: '*' },
    { name: 'protectedBranches', type: 'json' },
    { name: 'triggerOnPush', type: 'boolean', defaultValue: true },
    { name: 'triggerOnMergeRequest', type: 'boolean', defaultValue: true },
    { name: 'pollMergeRequests', type: 'boolean', defaultValue: false },
    { name: 'webhookSecret', type: 'text' },
    { name: 'runnerBackend', type: 'string', length: 32, defaultValue: 'external_ci' },
    { name: 'portainerInstanceId', type: 'bigInt' },
    { name: 'portainerEndpointId', type: 'bigInt' },
    { name: 'runnerImage', type: 'string', length: 255 },
    { name: 'runnerCommand', type: 'text' },
    { name: 'runnerNetwork', type: 'string', length: 128 },
    { name: 'runnerEnv', type: 'json' },
    { name: 'runnerTimeoutMs', type: 'integer', defaultValue: 300000 },
    { name: 'qaInstanceId', type: 'bigInt' },
    { name: 'qaEndpointId', type: 'bigInt' },
    { name: 'qaStackId', type: 'bigInt' },
    { name: 'qaAppServices', type: 'json' },
    { name: 'publishCommitStatus', type: 'boolean', defaultValue: true },
    { name: 'statusContext', type: 'string', length: 128, defaultValue: 'nocobase/ci-test-manager' },
    { name: 'publishPrComment', type: 'boolean', defaultValue: true },
    { name: 'enrichGitReview', type: 'boolean', defaultValue: true },
    { name: 'portainerPipelineId', type: 'bigInt' },
    { name: 'deployStackId', type: 'bigInt' },
    { name: 'deployEndpointId', type: 'bigInt' },
    { name: 'deployInstanceId', type: 'bigInt' },
    { name: 'deployGateMode', type: 'string', length: 32, defaultValue: 'none' },
    { name: 'gateApproverIds', type: 'json' },
    { name: 'dbBackwardCompatible', type: 'boolean', defaultValue: false },
    { name: 'promotionHalted', type: 'boolean', defaultValue: false },
    { name: 'promotionHaltReason', type: 'text' },
    { name: 'lastKnownGoodSnapshot', type: 'json' },
    { name: 'enableAiTriage', type: 'boolean', defaultValue: true },
    { name: 'agentLoopPatternKey', type: 'string', length: 128 },
    { name: 'smokeOnClusterHotReload', type: 'boolean', defaultValue: false },
    { name: 'lastPolledMrHeads', type: 'json' },
    { name: 'createdAt', type: 'date' },
    { name: 'updatedAt', type: 'date' },
  ],
} as CollectionOptions;
