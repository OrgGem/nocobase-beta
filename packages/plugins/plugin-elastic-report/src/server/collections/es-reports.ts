/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import { DATA_VIEWS_COLLECTION, REPORTS_COLLECTION } from '../../shared/constants';

export default defineCollection({
  name: REPORTS_COLLECTION,
  title: 'Elasticsearch Reports',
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
      type: 'text',
      name: 'description',
      allowNull: true,
    },
    {
      type: 'bigInt',
      name: 'dataViewId',
      allowNull: false,
      index: true,
    },
    {
      type: 'belongsTo',
      name: 'dataView',
      target: DATA_VIEWS_COLLECTION,
      foreignKey: 'dataViewId',
      targetKey: 'id',
      constraints: false,
    },
    {
      type: 'string',
      name: 'visualization',
      allowNull: false,
      defaultValue: 'table',
    },
    {
      type: 'json',
      name: 'spec',
      allowNull: false,
    },
    {
      type: 'boolean',
      name: 'published',
      allowNull: false,
      defaultValue: true,
      index: true,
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
    {
      type: 'context',
      name: 'updatedById',
      dataIndex: 'state.currentUser.id',
    },
  ],
});
