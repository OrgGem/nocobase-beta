/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import { browserActTool, browserOpenTool, browserSandboxTools, browserSearchTool } from '../browser-tools';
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
  it('registers client-only browser search, open and act tools with expected permissions and no backend fetch', async () => {
    expect(browserSandboxTools).toHaveLength(3);
    expect(browserSearchTool.execution).toBe('frontend');
    expect(browserSearchTool.defaultPermission).toBe('ALLOW');
    expect(browserOpenTool.execution).toBe('frontend');
    expect(browserOpenTool.defaultPermission).toBe('ALLOW');
    expect(browserActTool.execution).toBe('frontend');
    expect(browserActTool.defaultPermission).toBe('ASK');

    const ctx = {
      action: {
        params: {
          values: {
            toolCallResults: [{ id: 'search-1', result: { status: 'success', content: '{"ok":true,"view":"serp"}' } }],
          },
        },
      },
      t: (key: string) => key,
    } as unknown as Parameters<typeof browserSearchTool.invoke>[0];

    expect(
      await browserSearchTool.invoke(ctx, { query: 'capnweb' }, { toolCallId: 'search-1', writer: () => {} }),
    ).toEqual({
      status: 'success',
      content: '{"ok":true,"view":"serp"}',
    });
    expect(await browserOpenTool.invoke(ctx, { ref: 'e1' }, { toolCallId: 'missing', writer: () => {} })).toMatchObject(
      {
        status: 'error',
      },
    );
  });
});
