/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import { CHANNELS, COLLECTIONS, RUN_DIRECTIONS, RUN_STATUS } from '../../shared/constants';

export default defineCollection({
  name: COLLECTIONS.runs,
  title: 'Migration Runs',
  autoGenId: true,
  createdAt: true,
  updatedAt: true,
  createdBy: true,
  updatedBy: true,
  fields: [
    {
      type: 'string',
      name: 'title',
      allowNull: false,
      interface: 'input',
    },
    {
      type: 'string',
      name: 'direction',
      defaultValue: RUN_DIRECTIONS.export,
      allowNull: false,
      interface: 'select',
    },
    {
      type: 'string',
      name: 'channel',
      defaultValue: CHANNELS.local,
      allowNull: false,
      interface: 'select',
    },
    {
      type: 'bigInt',
      name: 'profileId',
      interface: 'integer',
    },
    {
      type: 'string',
      name: 'workflowKey',
      interface: 'input',
    },
    {
      type: 'string',
      name: 'status',
      defaultValue: RUN_STATUS.queued,
      allowNull: false,
      interface: 'select',
    },
    {
      type: 'boolean',
      name: 'requireApproval',
      defaultValue: false,
      interface: 'checkbox',
    },
    {
      type: 'json',
      name: 'approverIds',
      defaultValue: [],
      interface: 'json',
    },
    {
      type: 'json',
      name: 'selection',
      defaultValue: {},
      interface: 'json',
    },
    {
      type: 'json',
      name: 'transportConfig',
      defaultValue: {},
      interface: 'json',
    },
    {
      type: 'json',
      name: 'importOptions',
      defaultValue: {},
      interface: 'json',
    },
    {
      type: 'json',
      name: 'artifactMeta',
      defaultValue: null,
      interface: 'json',
    },
    {
      type: 'json',
      name: 'validationSummary',
      defaultValue: null,
      interface: 'json',
    },
    {
      type: 'json',
      name: 'resultSummary',
      defaultValue: null,
      interface: 'json',
    },
    {
      type: 'text',
      name: 'errorMessage',
      interface: 'textarea',
    },
    {
      type: 'bigInt',
      name: 'executionId',
      interface: 'integer',
    },
    {
      type: 'bigInt',
      name: 'jobId',
      interface: 'integer',
    },
  ],
});
