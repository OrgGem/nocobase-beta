// SPDX-License-Identifier: Apache-2.0
import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'agentCodeModeExecutions',
  fields: [
    {
      name: 'id',
      type: 'string',
      primaryKey: true,
      allowNull: false,
      length: 100,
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
      name: 'sessionId',
      type: 'string',
      length: 100,
    },
    {
      name: 'toolCallId',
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
      name: 'generation',
      type: 'string',
      length: 100,
    },
    {
      name: 'codeDigest',
      type: 'string',
      length: 100,
    },
    {
      name: 'status',
      type: 'string',
      length: 100,
    },
    {
      name: 'startedAt',
      type: 'date',
    },
    {
      name: 'deadlineAt',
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
      name: 'calls',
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
      name: 'logDigest',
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
      fields: ['ownerId', 'sessionId', 'toolCallId'],
    },
    {
      fields: ['rootSessionId', 'startedAt'],
    },
  ],
});
