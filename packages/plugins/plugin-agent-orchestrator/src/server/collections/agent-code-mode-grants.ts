// SPDX-License-Identifier: Apache-2.0
import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'agentCodeModeGrants',
  fields: [
    {
      name: 'id',
      type: 'bigInt',
      primaryKey: true,
      allowNull: false,
      autoIncrement: true,
    },
    {
      name: 'ownerId',
      type: 'bigInt',
    },
    {
      name: 'rootSessionId',
      type: 'string',
      length: 100,
    },
    {
      name: 'pathKey',
      type: 'string',
      length: 100,
    },
    {
      name: 'path',
      type: 'json',
    },
    {
      name: 'digest',
      type: 'string',
      length: 100,
    },
    {
      name: 'snapshot',
      type: 'json',
    },
    {
      name: 'generation',
      type: 'string',
      length: 100,
    },
    {
      name: 'enabled',
      type: 'boolean',
    },
    {
      name: 'grantedAt',
      type: 'date',
    },
    {
      name: 'revokedAt',
      type: 'date',
    },
    {
      name: 'createdAt',
      type: 'date',
    },
    {
      name: 'updatedAt',
      type: 'date',
    },
  ],
  indexes: [
    {
      unique: true,
      fields: ['ownerId', 'rootSessionId', 'pathKey'],
    },
  ],
});
