// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { vi } from 'vitest';

import {
  branchMatches,
  pickFlowMatchingBranch,
  resolveBackgroundReviewRoles,
  triggerReviewInternal,
} from '../actions/review';

function record(values: Record<string, unknown>) {
  return {
    get(attribute: string) {
      return values[attribute];
    },
  };
}

function createApp(enqueue?: (input: Record<string, unknown>) => Promise<number>) {
  const reviewService = enqueue ? { enqueue } : undefined;
  return {
    pm: {
      get: vi.fn((name: string) => (name === 'git-manager' ? { reviewService } : undefined)),
    },
  } as unknown as Application;
}

describe('Git Manager review admission adapter', () => {
  it('delegates the selected manual request to the durable review service', async () => {
    const enqueue = vi.fn(async () => 99);
    const app = createApp(enqueue);
    const input = {
      flowId: 8,
      repositoryId: 20,
      targetType: 'commit' as const,
      commitSha: 'a'.repeat(40),
      triggeredBy: 'manual' as const,
      userId: 7,
      actorRoles: ['root'],
    };

    await expect(triggerReviewInternal(app, input)).resolves.toBe(99);
    expect(app.pm.get).toHaveBeenCalledWith('git-manager');
    expect(enqueue).toHaveBeenCalledWith(input);
  });

  it('fails closed when the durable review service is not registered', async () => {
    await expect(
      triggerReviewInternal(createApp(), {
        repositoryId: 20,
        targetType: 'branch',
        branch: 'main',
        userId: 7,
        actorRoles: ['root'],
      }),
    ).rejects.toThrow('Git review workflow service is unavailable');
  });

  it('fails closed when a manual review actor has no resolvable roles', async () => {
    const db = {
      getRepository: vi.fn().mockReturnValue({ find: vi.fn().mockResolvedValue([]) }),
    };

    await expect(resolveBackgroundReviewRoles(db, 7)).rejects.toThrow('Unable to resolve roles for review actor');
    await expect(resolveBackgroundReviewRoles(db, null)).resolves.toEqual(['admin']);
  });

  it('matches flows by branch filter and fails closed on invalid regex', () => {
    const releaseFlow = record({ id: 1, branchFilter: '^release/' });
    const badRegexFlow = record({ id: 2, branchFilter: '[invalid' });
    const catchAllFlow = record({ id: 3, branchFilter: null });

    expect(branchMatches(releaseFlow, 'release/2.2')).toBe(true);
    expect(branchMatches(releaseFlow, 'feature/x')).toBe(false);
    expect(branchMatches(badRegexFlow, 'main')).toBe(false);
    expect(pickFlowMatchingBranch([badRegexFlow, releaseFlow, catchAllFlow], 'main')).toBe(catchAllFlow);
  });
});
