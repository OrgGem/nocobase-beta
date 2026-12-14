// SPDX-License-Identifier: Apache-2.0

import type Application from '@nocobase/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForBuildStackExitZero } from '../services/GitPipelineService';

const client = vi.hoisted(() => ({
  listStackContainers: vi.fn(),
  inspectContainer: vi.fn(),
  getRawStack: vi.fn(),
  startContainer: vi.fn(),
  startStack: vi.fn(),
  waitForStackSettlement: vi.fn(),
  getContainerLogs: vi.fn(),
}));

vi.mock('../instructions/helpers', () => ({
  resolvePortainerInstance: async () => ({ client }),
  redactLogText: (s: string) => s,
}));

describe('build exit verification', () => {
  const start = Date.parse('2026-01-01T12:00:00Z');
  const old = { id: 'builder', state: 'exited', exitCode: 0, finishedAt: new Date(start - 5000).toISOString() };
  const fresh = { ...old, startedAt: new Date(start).toISOString(), finishedAt: new Date(start + 10).toISOString() };
  const wait = () =>
    waitForBuildStackExitZero({
      app: {} as Application,
      endpointId: 1,
      stackId: 2,
      stackName: 'build',
      redeployStartedAtMs: start,
      timeoutMs: 1000,
      pollIntervalMs: 50,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    client.listStackContainers.mockResolvedValue([{ id: 'builder' }]);
    client.getRawStack.mockResolvedValue({ Status: 2 });
    client.getContainerLogs.mockResolvedValue('');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('restarts an inactive stack once and waits for the actual build', async () => {
    client.inspectContainer.mockResolvedValueOnce(old).mockResolvedValueOnce(old).mockResolvedValue(fresh);
    const result = wait();
    await vi.advanceTimersByTimeAsync(150);
    expect(await result).toEqual([fresh]);
    expect(client.startStack).toHaveBeenCalledTimes(1);
    expect(client.startContainer).not.toHaveBeenCalled();
  });

  it('starts each stale builder once when Portainer still considers the stack active', async () => {
    client.getRawStack.mockResolvedValue({ Status: 1 });
    client.startStack.mockRejectedValue(new Error('A stack with this name is already running'));
    client.listStackContainers.mockResolvedValue([{ id: 'first' }, { id: 'second' }]);
    const started = new Set<string>();
    client.startContainer.mockImplementation(async (_endpoint: number, id: string) => {
      started.add(id);
    });
    client.inspectContainer.mockImplementation(async (_endpoint: number, id: string) => ({
      ...(started.has(id) ? fresh : old),
      id,
    }));
    const result = expect(wait()).resolves.toEqual([
      { ...fresh, id: 'first' },
      { ...fresh, id: 'second' },
    ]);
    await vi.advanceTimersByTimeAsync(200);
    await result;
    expect(client.startStack).not.toHaveBeenCalled();
    expect(client.startContainer).toHaveBeenCalledTimes(2);
  });

  it('leaves a deploying stack alone while Docker is publishing the new exit', async () => {
    client.getRawStack.mockResolvedValue({ Status: 3 });
    client.inspectContainer.mockResolvedValueOnce(old).mockResolvedValueOnce(old).mockResolvedValue(fresh);
    const result = wait();
    await vi.advanceTimersByTimeAsync(150);
    expect(await result).toEqual([fresh]);
    expect(client.startStack).not.toHaveBeenCalled();
    expect(client.startContainer).not.toHaveBeenCalled();
  });

  it('does not restart a builder that finishes a new run between polls', async () => {
    client.getRawStack.mockResolvedValue({ Status: 1 });
    client.inspectContainer.mockResolvedValueOnce(old).mockResolvedValue(fresh);
    const result = wait();
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toEqual([fresh]);
    expect(client.startContainer).not.toHaveBeenCalled();
    expect(client.startStack).not.toHaveBeenCalled();
  });

  it('reports a failed deployment without starting stale containers', async () => {
    client.getRawStack.mockResolvedValue({ Status: 4 });
    client.inspectContainer.mockResolvedValue(old);
    const result = expect(wait()).rejects.toMatchObject({ code: 'DEPLOYMENT_FAILED' });
    await vi.advanceTimersByTimeAsync(100);
    await result;
    expect(client.startContainer).not.toHaveBeenCalled();
    expect(client.startStack).not.toHaveBeenCalled();
  });

  it.each([
    old,
    { ...old, finishedAt: undefined },
    { ...old, finishedAt: 'invalid' },
    { ...fresh, startedAt: old.finishedAt },
    { ...old, finishedAt: new Date(start - 10).toISOString() },
  ])('times out without proof that the build finished in this run (%j)', async (inspection) => {
    client.inspectContainer.mockResolvedValue(inspection);
    const result = expect(wait()).rejects.toMatchObject({ code: 'BUILD_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(1100);
    await result;
  });

  it('waits for every builder and surfaces a fresh nonzero exit', async () => {
    client.listStackContainers.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    client.inspectContainer
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(old)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce({ ...fresh, exitCode: 1 });
    const result = expect(wait()).rejects.toMatchObject({ code: 'BUILD_CONTAINER_FAILED' });
    await vi.advanceTimersByTimeAsync(150);
    await result;
    expect(client.startStack).not.toHaveBeenCalled();
  });

  it('fails fast when a builder container enters dead state with zeroed finishedAt', async () => {
    client.inspectContainer.mockResolvedValue({
      id: 'builder',
      state: 'dead',
      exitCode: 137,
      finishedAt: '0001-01-01T00:00:00Z',
    });
    const result = expect(wait()).rejects.toMatchObject({ code: 'BUILD_CONTAINER_FAILED' });
    await vi.advanceTimersByTimeAsync(50);
    await result;
  });

  it('accepts remote Docker timestamps within explicit clockSkewToleranceMs', async () => {
    const skewed = {
      id: 'builder',
      state: 'exited',
      exitCode: 0,
      startedAt: new Date(start - 1500).toISOString(),
      finishedAt: new Date(start - 500).toISOString(),
    };
    client.inspectContainer.mockResolvedValue(skewed);
    const result = waitForBuildStackExitZero({
      app: {} as Application,
      endpointId: 1,
      stackId: 2,
      stackName: 'build',
      redeployStartedAtMs: start,
      timeoutMs: 1000,
      pollIntervalMs: 50,
      clockSkewToleranceMs: 2000,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toEqual([skewed]);
  });
});
