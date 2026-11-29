/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import { validateRequest, validateResult } from '../protocol';

const good = { ok: true, result: { value: 1 }, stdout: '', stderr: '', files: [] };
describe('sandbox boundary validation', () => {
  it('rejects unbounded execution, code and input', () => {
    expect(() => validateRequest({ code: 'pass', timeoutMs: 0 })).toThrow();
    expect(() => validateRequest({ code: 'pass', timeoutMs: 30001 })).toThrow();
    expect(() => validateRequest({ code: 'x'.repeat(64001) })).toThrow();
    expect(() => validateRequest({ code: 'pass', input: 'x'.repeat(256001) })).toThrow();
  });
  it('does not trust files or response shape from the guest', () => {
    for (const name of ['../x', '/tmp/x', '<script>', 'a/secret', 'a..b'])
      expect(() => validateResult({ ...good, files: [{ name, base64: 'eA==' }] })).toThrow();
    expect(() => validateResult({ ...good, ok: 'true' })).toThrow();
    expect(() => validateResult({ ...good, files: [{ name: 'a', base64: '!' }] })).toThrow();
    expect(() => validateResult({ ...good, files: Array(11).fill({ name: 'a', base64: 'eA==' }) })).toThrow();
    expect(() => validateResult({ ...good, result: 'x'.repeat(64001) })).toThrow();
    expect(validateResult(good)).toEqual(good);
  });
});
