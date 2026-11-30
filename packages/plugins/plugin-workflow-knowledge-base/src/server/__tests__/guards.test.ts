/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { describe, expect, it, vi } from 'vitest';
import { guardManagedWorkflowActions } from '../guards';
import { WORKFLOW_KEY } from '../templates';

function fixture(type = 'crypto-toolkit', resourceName = 'flow_nodes', actionName = 'test') {
  const find = vi.fn().mockResolvedValue([{ id: 1, workflowId: 10 }]);
  const findOne = vi.fn().mockResolvedValue({ id: 10, key: WORKFLOW_KEY });
  const getRepository = vi.fn().mockReturnValue({ find, findOne });
  const resolveActionParams = vi.fn().mockResolvedValue({ can: true, mergedParams: {} });
  const next = vi.fn();
  const ctx = {
    action: { resourceName, actionName, sourceId: 10, params: { values: { type, config: {} } } },
    db: { getRepository },
    app: { dataSourceManager: { get: () => ({ acl: { resolveActionParams } }) } },
    t: (message: string) => message,
    throw: (status: number) => {
      throw new Error(String(status));
    },
  };
  return { ctx: ctx as unknown as Context, next, getRepository, find };
}

describe('Knowledge Base node test guard', () => {
  it.each(['crypto-toolkit', 'calculation', 'request'])('allows %s without scanning managed nodes', async (type) => {
    const { ctx, next, getRepository } = fixture(type);
    await guardManagedWorkflowActions(ctx, next);
    expect(next).toHaveBeenCalledOnce();
    expect(getRepository).not.toHaveBeenCalled();
  });

  it.each([
    'kb-vectorize-prepare',
    'kb-vectorize-extract',
    'kb-vectorize-split',
    'kb-vectorize-batch',
    'kb-vectorize-activate',
    'kb-vectorize-finalize',
  ])('rejects direct tests of %s even without a persisted node ID', async (type) => {
    const { ctx, next } = fixture(type);
    await expect(guardManagedWorkflowActions(ctx, next)).rejects.toThrow('403');
    expect(next).not.toHaveBeenCalled();
  });

  it('keeps managed workflow association protection', async () => {
    const { ctx, next } = fixture('crypto-toolkit', 'workflows.nodes');
    await expect(guardManagedWorkflowActions(ctx, next)).rejects.toThrow('403');
    expect(next).not.toHaveBeenCalled();
  });

  it('still rejects mutations of persisted managed nodes', async () => {
    const { ctx, next, find } = fixture('crypto-toolkit', 'flow_nodes', 'update');
    await expect(guardManagedWorkflowActions(ctx, next)).rejects.toThrow('403');
    expect(find).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it('does not bypass downstream authorization', async () => {
    const { ctx } = fixture();
    await expect(
      guardManagedWorkflowActions(ctx, async () => {
        throw new Error('ACL denied');
      }),
    ).rejects.toThrow('ACL denied');
  });
});
