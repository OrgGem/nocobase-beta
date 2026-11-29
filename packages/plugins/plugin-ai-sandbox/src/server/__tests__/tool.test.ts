/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import { browserTool } from '../tool';

describe('AI Employee browser execution', () => {
  it('registers a frontend tool and relays only the matching tool call result', async () => {
    expect(browserTool.execution).toBe('frontend');
    expect(browserTool.defaultPermission).toBe('ASK');
    const ctx = {
      action: {
        params: {
          values: {
            toolCallResults: [
              { id: 'other', result: { status: 'success', content: 'other output' } },
              { id: 'target', result: { status: 'success', content: '{"result":42}' } },
            ],
          },
        },
      },
      t: (key: string) => key,
    } as unknown as Parameters<typeof browserTool.invoke>[0];
    expect(await browserTool.invoke(ctx, {}, { toolCallId: 'target', writer: () => {} })).toEqual({
      status: 'success',
      content: '{"result":42}',
    });
    expect(await browserTool.invoke(ctx, {}, { toolCallId: 'missing', writer: () => {} })).toMatchObject({
      status: 'error',
    });
  });
  it('rejects forged result envelopes and excessive response sizes', async () => {
    for (const result of [
      { status: 'success', content: 'x'.repeat(300001) },
      { status: 'success', content: {} },
      { content: 'untyped' },
    ]) {
      const ctx = {
        action: { params: { values: { toolCallResults: [{ id: 'target', result }] } } },
        t: (key: string) => key,
      } as unknown as Parameters<typeof browserTool.invoke>[0];
      expect(await browserTool.invoke(ctx, {}, { toolCallId: 'target', writer: () => {} })).toMatchObject({
        status: 'error',
      });
    }
  });
});
