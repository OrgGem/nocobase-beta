/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import { DATA_VIEWS_COLLECTION } from '../../shared/constants';

export default defineCollection({
  name: DATA_VIEWS_COLLECTION,
  title: 'Elasticsearch Report Data Views',
  filterTargetKey: 'id',
  autoGenId: true,
  timestamps: true,
  fields: [
    {
      type: 'string',
      name: 'title',
      allowNull: false,
    },
    {
      type: 'string',
      name: 'dataSourceKey',
      allowNull: false,
      index: true,
    },
    {
      type: 'string',
      name: 'indexPattern',
      allowNull: false,
    },
    {
      type: 'string',
      name: 'timeField',
      allowNull: true,
    },
    {
      type: 'text',
      name: 'description',
      allowNull: true,
    },
    {
      type: 'json',
      name: 'cachedFields',
      allowNull: true,
    },
    {
      type: 'json',
      name: 'allowedRoles',
      allowNull: true,
      defaultValue: [],
    },
    {
      type: 'context',
      name: 'createdById',
      dataIndex: 'state.currentUser.id',
      createOnly: true,
    },
  ],
});
