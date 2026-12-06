/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { sameValue } from '../records';

describe('record write verification', () => {
  it('accepts the values Postgres returns for a requested decimal, integer or datetime', () => {
    expect(sameValue('decimal', '10.50', 10.5)).toBe(true);
    expect(sameValue('decimal', '10.00', 10)).toBe(true);
    expect(sameValue('decimal', '123456789012345678.10', '123456789012345678.1')).toBe(true);
    expect(sameValue('integer', 5, '5')).toBe(true);
    expect(sameValue('bigInt', '9007199254740993', '9007199254740993')).toBe(true);
    expect(sameValue('datetimeTz', '2026-01-01T00:00:00.000Z', '2026-01-01T07:00:00+07:00')).toBe(true);
    expect(sameValue('date', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00Z')).toBe(true);
  });
  it('still reports real differences and keeps other types exact', () => {
    expect(sameValue('decimal', '10.51', 10.5)).toBe(false);
    expect(sameValue('decimal', '123456789012345678.1', '123456789012345678.2')).toBe(false);
    expect(sameValue('bigInt', '9007199254740993', '9007199254740992')).toBe(false);
    expect(sameValue('integer', null, 0)).toBe(false);
    expect(sameValue('integer', '', 0)).toBe(false);
    expect(sameValue('datetimeTz', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01Z')).toBe(false);
    expect(sameValue('string', '1.0', '1')).toBe(false);
    expect(sameValue('string', 'Done', 'Done')).toBe(true);
    expect(sameValue('boolean', true, 'true')).toBe(false);
  });
});
