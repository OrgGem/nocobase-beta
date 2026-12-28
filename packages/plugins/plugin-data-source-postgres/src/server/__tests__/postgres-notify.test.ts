/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { parseChange } from '../workflow/trigger';
import { postgresNotifySql } from '../../notify-sql';

describe('PostgreSQL change notifications', () => {
  const event = { id: '9223372036854775807', schema: 'public', table: 'orders', operation: 'INSERT' };

  it('preserves string keys without taking workflow IDs or record data from the channel', () => {
    expect(parseChange(JSON.stringify({ ...event, data: { status: 'paid' }, workflowId: 1 }))).toEqual(event);
    expect(parseChange(JSON.stringify({ ...event, id: 0, operation: 'UPDATE' }))?.id).toBe(0);
  });

  it('accepts only the event reference and target for DELETE, never payload data', () => {
    const deleted = {
      schema: 'public',
      table: 'orders',
      target: 'order_view',
      operation: 'DELETE',
      eventId: '076f01b1-30a9-4f29-8b54-b7e791d4ef37',
    };
    expect(parseChange(JSON.stringify({ ...deleted, id: 3, data: { status: 'fake' } }))).toEqual(deleted);
    for (const invalid of [{ target: '' }, { eventId: 'fake' }, { eventId: undefined }]) {
      expect(parseChange(JSON.stringify({ ...deleted, ...invalid }))).toBeUndefined();
    }
  });

  it('ignores malformed payloads, non-scalar keys and unsupported operations', () => {
    expect(parseChange('{')).toBeUndefined();
    for (const invalid of [
      { operation: 'DELETE' },
      { schema: null },
      { table: ' ' },
      { eventId: {} },
      { changed: 'price' },
      { changed: [null] },
      { id: ['42'] },
      { id: { $ne: 42 } },
      { id: null },
      { id: 1.23 },
      { id: 2 ** 53 },
    ]) {
      expect(parseChange(JSON.stringify({ ...event, ...invalid }))).toBeUndefined();
    }
  });

  it('quotes schema, table and column names in the SQL displayed for manual installation', () => {
    const sql = postgresNotifySql('a"b', 'My "Orders"', "quote'key");
    expect(sql).toContain('ON "a""b"."My ""Orders"""');
    expect(sql).toContain(`"a""b".nocobase_notify_change(E'quote''key')`);
  });
});
