/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';
import type { Model } from '@nocobase/database';
import { RESOURCE } from '../constants';

export type CallbackBody = Record<string, unknown> | unknown[];

export interface CallbackRow extends Model {
  waitId: string;
  executionId: string;
  jobId: string | null;
  userId: string;
  referenceField: string | null;
  referenceValue: string | null;
  state: 'waiting' | 'received' | 'timeout';
  expiresAtMs: string | number;
  nextCheckMs: string | number | null;
  purgeAtMs: string | number | null;
  payload: CallbackBody | null;
}
export default defineCollection({
  name: RESOURCE,
  autoGenId: false,
  filterTargetKey: 'waitId',
  dumpRules: { group: 'log' },
  migrationRules: ['schema-only'],
  fields: [
    { type: 'string', name: 'waitId', primaryKey: true },
    { type: 'bigInt', name: 'executionId', allowNull: false },
    { type: 'bigInt', name: 'jobId', unique: true },
    { type: 'bigInt', name: 'userId', allowNull: false },
    { type: 'string', name: 'referenceField' },
    { type: 'string', name: 'referenceValue' },
    { type: 'string', name: 'state', allowNull: false },
    { type: 'bigInt', name: 'expiresAtMs', allowNull: false },
    { type: 'bigInt', name: 'nextCheckMs' },
    { type: 'bigInt', name: 'purgeAtMs' },
    { type: 'json', name: 'payload' },
  ],
  indexes: [{ fields: ['nextCheckMs'] }, { fields: ['purgeAtMs'] }],
});
