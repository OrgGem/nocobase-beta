/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import { CHANNELS, COLLECTIONS } from '../../shared/constants';

export default defineCollection({
  name: COLLECTIONS.profiles,
  title: 'Migration Profiles',
  autoGenId: true,
  createdAt: true,
  updatedAt: true,
  createdBy: true,
  updatedBy: true,
  fields: [
    {
      type: 'string',
      name: 'name',
      allowNull: false,
      unique: true,
      interface: 'input',
    },
    {
      type: 'text',
      name: 'description',
      interface: 'textarea',
    },
    {
      type: 'string',
      name: 'defaultChannel',
      defaultValue: CHANNELS.local,
      interface: 'select',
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
  ],
});
