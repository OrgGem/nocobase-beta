/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'apiRequestLogs',
  title: 'API Request Logs',
  fields: [
    {
      type: 'string',
      name: 'requestId',
      index: true,
    },
    {
      type: 'bigInt',
      name: 'routeId',
      index: true,
    },
    {
      type: 'string',
      name: 'routeName',
      index: true,
    },
    {
      type: 'string',
      name: 'direction',
      index: true,
    },
    {
      type: 'string',
      name: 'method',
      index: true,
    },
    {
      type: 'string',
      name: 'path',
    },
    {
      type: 'bigInt',
      name: 'partnerId',
      index: true,
    },
    {
      type: 'belongsTo',
      name: 'partner',
      target: 'apiPartners',
      foreignKey: 'partnerId',
    },
    {
      type: 'bigInt',
      name: 'apiKeyId',
    },
    {
      type: 'bigInt',
      name: 'userId',
      index: true,
    },
    {
      type: 'string',
      name: 'roleName',
    },
    {
      type: 'string',
      name: 'clientIp',
    },
    {
      type: 'text',
      name: 'userAgent',
    },
    {
      type: 'string',
      name: 'status',
      index: true,
    },
    {
      type: 'integer',
      name: 'httpStatus',
      index: true,
    },
    {
      type: 'integer',
      name: 'upstreamStatus',
    },
    {
      type: 'integer',
      name: 'attempt',
    },
    {
      type: 'string',
      name: 'errorCode',
    },
    {
      type: 'text',
      name: 'error',
    },
    {
      type: 'integer',
      name: 'requestBytes',
    },
    {
      type: 'integer',
      name: 'responseBytes',
    },
    {
      type: 'string',
      name: 'requestSha256',
    },
    {
      type: 'string',
      name: 'responseSha256',
    },
    {
      type: 'text',
      name: 'requestPayload',
    },
    {
      type: 'text',
      name: 'responsePayload',
    },
    {
      type: 'json',
      name: 'requestHeaders',
    },
    {
      type: 'json',
      name: 'responseHeaders',
    },
    {
      type: 'text',
      name: 'headersSearchText',
    },
    {
      type: 'date',
      name: 'startedAt',
    },
    {
      type: 'date',
      name: 'finishedAt',
    },
    {
      type: 'integer',
      name: 'durationMs',
    },
    {
      type: 'date',
      name: 'createdAt',
      index: true,
    },
  ],
});
