// SPDX-License-Identifier: Apache-2.0

export interface LockHandleLike {
  runExclusive: <T>(task: () => Promise<T>, ttl: number) => Promise<T>;
}

export interface LockManagerLike {
  tryAcquire?: (key: string, timeout?: number) => Promise<LockHandleLike>;
}

export interface LockableAppLike {
  lockManager?: LockManagerLike;
  logger?: {
    debug?: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    info?: (...args: unknown[]) => void;
  };
}

function isLockAcquireError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && typeof (error as { constructor?: unknown }).constructor === 'function') {
    const name = (error as { constructor?: { name?: string } }).constructor?.name;
    if (name === 'LockAcquireError' || name === 'LockAbortError') return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /lock (is locked|acquire timed out|acquire timeout)/i.test(message);
}

export async function tryRunExclusive<T>(
  app: LockableAppLike,
  key: string,
  ttlMs: number,
  task: () => Promise<T>,
): Promise<{ executed: boolean; result?: T }> {
  const lockManager = app.lockManager;
  if (!lockManager?.tryAcquire) {
    const result = await task();
    return { executed: true, result };
  }

  try {
    const lock = await lockManager.tryAcquire(`dpm:${key}`, 0);
    const result = await lock.runExclusive(task, ttlMs);
    return { executed: true, result };
  } catch (error: unknown) {
    if (isLockAcquireError(error)) {
      app.logger?.debug?.(`[dpm-lock] skipped "${key}" because another node holds the lock`);
      return { executed: false };
    }
    throw error;
  }
}

export function scheduleDistributedInterval(
  app: LockableAppLike,
  key: string,
  task: () => Promise<void>,
  intervalMs: number,
  ttlMs = Math.max(5_000, Math.min(intervalMs - 1_000, 300_000)),
): NodeJS.Timeout {
  const timer = setInterval(() => {
    tryRunExclusive(app, key, ttlMs, task).catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      app.logger?.warn?.(`[dpm-lock] background task "${key}" failed: ${msg}`);
    });
  }, intervalMs);

  timer.unref?.();
  return timer;
}
