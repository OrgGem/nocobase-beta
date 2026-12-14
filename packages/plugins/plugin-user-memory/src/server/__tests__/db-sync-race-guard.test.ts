/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import {
  isDuplicateUserMemoryProfilesUserIdIndexError,
  isUserMemoryProfilesUserIdIndex,
} from '../utils/db-sync-race-guard';

describe('db sync race guard', () => {
  it('matches the user memory profile userId index by generated index name', () => {
    expect(
      isUserMemoryProfilesUserIdIndex('user_memory_profiles', ['user_id'], {
        name: 'user_memory_profiles_user_id',
      }),
    ).toBe(true);
  });

  it('matches the user memory profile userId index by table and field', () => {
    expect(isUserMemoryProfilesUserIdIndex({ tableName: 'userMemoryProfiles' }, ['userId'])).toBe(true);
  });

  it('does not match unrelated indexes', () => {
    expect(isUserMemoryProfilesUserIdIndex('user_memory_sync_logs', ['user_id'])).toBe(false);
    expect(isUserMemoryProfilesUserIdIndex('user_memory_profiles', ['status'])).toBe(false);
  });

  it('recognizes PostgreSQL duplicate-index errors for the target index', () => {
    expect(
      isDuplicateUserMemoryProfilesUserIdIndexError({
        original: {
          code: '42P07',
          message: 'relation "user_memory_profiles_user_id" already exists',
        },
      }),
    ).toBe(true);
  });

  it('does not swallow duplicate errors for other indexes', () => {
    expect(
      isDuplicateUserMemoryProfilesUserIdIndexError({
        original: {
          code: '42P07',
          message: 'relation "some_other_index" already exists',
        },
      }),
    ).toBe(false);
  });

  it('recognizes PostgreSQL 23505 pg_class_relname_nsp_index catalog race for the target index', () => {
    expect(
      isDuplicateUserMemoryProfilesUserIdIndexError({
        name: 'SequelizeUniqueConstraintError',
        message: 'Validation error',
        parent: {
          code: '23505',
          constraint: 'pg_class_relname_nsp_index',
          detail: 'Key (relname, relnamespace)=(user_memory_profiles_user_id, 2200) already exists.',
        },
      }),
    ).toBe(true);

    expect(
      isDuplicateUserMemoryProfilesUserIdIndexError({
        name: 'SequelizeUniqueConstraintError',
        message: 'Validation error',
        parent: {
          code: '23505',
          constraint: 'pg_class_relname_nsp_index',
          detail: 'Key (relname, relnamespace)=(other_index, 2200) already exists.',
        },
      }),
    ).toBe(false);
  });
});
