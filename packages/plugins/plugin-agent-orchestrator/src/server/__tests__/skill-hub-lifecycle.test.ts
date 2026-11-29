// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SkillHubSubFeature } from '../skill-hub/plugin';

type Runtime = {
  runBackground(operation: () => Promise<unknown>): Promise<void>;
};
function fixture() {
  const app = { logger: { error: vi.fn() } };
  const feature = new SkillHubSubFeature({ app, db: {} });
  return { feature, app, runtime: feature as unknown as Runtime };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('Skill Hub background shutdown', () => {
  it('stops workflow execution and rejects late background callbacks', async () => {
    vi.useFakeTimers();
    vi.stubEnv('SKILL_HUB_SANDBOX', 'true');
    const { feature, runtime } = fixture();
    const poll = vi.fn();
    const stop = vi.fn().mockResolvedValue(undefined);
    Object.assign(feature, { workflowService: { stop } });
    await feature.stopBackground();
    await vi.advanceTimersByTimeAsync(60_000);
    await runtime.runBackground(poll);
    expect(poll).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drains work already in progress before shutdown completes', async () => {
    const { feature, runtime } = fixture();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = runtime.runBackground(() => gate);
    await Promise.resolve();
    let stopped = false;
    const stopping = feature.stopBackground().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await Promise.all([running, stopping]);
    expect(stopped).toBe(true);
  });

  it('reports callback errors without leaving an unhandled rejection', async () => {
    const { feature, app, runtime } = fixture();
    await runtime.runBackground(async () => {
      throw new Error('poll failed');
    });
    expect(app.logger.error).toHaveBeenCalledWith('[skill-hub] Background task failed', { error: 'poll failed' });
    await feature.stopBackground();
  });
});
