// SPDX-License-Identifier: Apache-2.0
import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'agentCodeModeCalls',
  fields: [
    {
      name: 'id',
      type: 'string',
      primaryKey: true,
      allowNull: false,
      length: 100,
    },
    {
      name: 'executionId',
      type: 'string',
      length: 100,
    },
    {
      name: 'guestCallId',
      type: 'string',
      length: 100,
    },
    {
      name: 'toolName',
      type: 'string',
      length: 100,
    },
    {
      name: 'status',
      type: 'string',
      length: 100,
    },
    {
      name: 'argsDigest',
      type: 'string',
      length: 100,
    },
    {
      name: 'authority',
      type: 'string',
      length: 100,
    },
    {
      name: 'permission',
      type: 'string',
      length: 100,
    },
    {
      name: 'approvalSource',
      type: 'string',
      length: 100,
    },
    {
      name: 'generation',
      type: 'string',
      length: 100,
    },
    {
      name: 'startedAt',
      type: 'date',
    },
    {
      name: 'endedAt',
      type: 'date',
    },
    {
      name: 'durationMs',
      type: 'integer',
    },
    {
      name: 'resultBytes',
      type: 'integer',
    },
    {
      name: 'resultDigest',
      type: 'string',
      length: 100,
    },
    {
      name: 'errorCode',
      type: 'string',
      length: 100,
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
      fields: ['executionId', 'guestCallId'],
    },
  ],
});
