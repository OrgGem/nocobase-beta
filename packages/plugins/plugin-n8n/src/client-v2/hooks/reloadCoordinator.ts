// SPDX-License-Identifier: Apache-2.0

export const MIN_RELOAD_DELAY_MS = 10_000;
export const MAX_ERROR_ATTEMPTS = 3;

interface CacheEntry {
  completedAt: number;
  hasData: boolean;
  data: unknown;
  failureCount: number;
  lastError: Error | null;
}

interface ReloadCoordinator {
  tail: Promise<void>;
  entries: Map<string, CacheEntry>;
}

export interface SequentialRequestOptions {
  signal?: AbortSignal;
  isReload?: boolean;
  force?: boolean;
  resetErrorBudget?: boolean;
  minDelayMs?: number;
  maxErrorAttempts?: number;
  onAttemptStart?: (attempt: number) => void;
  onAttemptError?: (error: Error, attempt: number, maxAttempts: number) => void;
}

export interface N8nRefreshOptions {
  force?: boolean;
  resetErrorBudget?: boolean;
}

type TurnOutcome<T> =
  | { kind: 'done'; data: T }
  | { kind: 'wait'; waitMs: number }
  | { kind: 'retry'; waitMs: number; error: Error; attempt: number }
  | { kind: 'fail'; error: Error };

const coordinators = new WeakMap<object, ReloadCoordinator>();

function getCoordinator(api: object): ReloadCoordinator {
  let coord = coordinators.get(api);
  if (!coord) {
    coord = {
      tail: Promise.resolve(),
      entries: new Map<string, CacheEntry>(),
    };
    coordinators.set(api, coord);
  }
  return coord;
}

function createAbortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const named = err as { name?: string; code?: string };
  return named.name === 'AbortError' || named.name === 'CanceledError' || named.code === 'ERR_CANCELED';
}

export function isForceRefreshOption(options?: N8nRefreshOptions | unknown): boolean {
  return Boolean(
    options && typeof options === 'object' && 'force' in options && (options as N8nRefreshOptions).force === true,
  );
}

export function isResetErrorBudgetOption(options?: N8nRefreshOptions | unknown): boolean {
  if (!options || typeof options !== 'object') return false;
  if ('force' in options && (options as N8nRefreshOptions).force === true) return true;
  if ('resetErrorBudget' in options && (options as N8nRefreshOptions).resetErrorBudget === true) return true;
  // A DOM/React SyntheticEvent passed via <Button onClick={refresh}> indicates an explicit manual click by the user.
  if ('nativeEvent' in options || 'preventDefault' in options) return true;
  return false;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function runInCoordinatorQueue<T>(coord: ReloadCoordinator, fn: () => Promise<T>): Promise<T> {
  const next = coord.tail.then(fn, fn);
  coord.tail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Executes n8n client data requests sequentially (one in-flight request per apiClient at a time),
 * enforces a minimum 10s delay between reloads, and retries failed requests at most 3 times total
 * with a 10s delay between attempts before halting further automatic retries.
 */
export async function runN8nSequentialRequest<T>(
  api: object,
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: SequentialRequestOptions = {},
): Promise<T> {
  const {
    signal,
    minDelayMs = MIN_RELOAD_DELAY_MS,
    maxErrorAttempts = MAX_ERROR_ATTEMPTS,
    onAttemptStart,
    onAttemptError,
  } = options;
  let currentIsReload = Boolean(options.isReload);
  let currentForce = Boolean(options.force);
  let pendingBudgetReset = Boolean(options.resetErrorBudget || options.force);
  const requestedAt = Date.now();
  const coord = getCoordinator(api);

  // Bounded loop: sleeps always happen outside coord.tail so waiting keys never block other sequential requests.
  for (;;) {
    throwIfAborted(signal);

    const snapshot = coord.entries.get(key);
    if (snapshot && !currentForce) {
      if (!pendingBudgetReset && snapshot.failureCount >= maxErrorAttempts) {
        throw snapshot.lastError ?? new Error(`Request failed after ${maxErrorAttempts} attempts`);
      }
      const elapsed = Date.now() - snapshot.completedAt;
      if (!currentIsReload && snapshot.hasData && elapsed < minDelayMs) {
        return snapshot.data as T;
      }
      if ((currentIsReload || !snapshot.hasData) && elapsed < minDelayMs) {
        await abortableDelay(minDelayMs - elapsed, signal);
      }
    }

    throwIfAborted(signal);

    const outcome = await runInCoordinatorQueue<TurnOutcome<T>>(coord, async () => {
      throwIfAborted(signal);

      const latest = coord.entries.get(key);
      if (latest && pendingBudgetReset) {
        if (!currentForce) {
          const age = Date.now() - latest.completedAt;
          if (age < minDelayMs) {
            return { kind: 'wait', waitMs: minDelayMs - age };
          }
        }
        latest.failureCount = 0;
        latest.lastError = null;
        pendingBudgetReset = false;
      } else if (latest && !currentForce) {
        if (latest.failureCount >= maxErrorAttempts) {
          return {
            kind: 'fail',
            error: latest.lastError ?? new Error(`Request failed after ${maxErrorAttempts} attempts`),
          };
        }
        const age = Date.now() - latest.completedAt;
        if (latest.hasData && (!currentIsReload || latest.completedAt >= requestedAt) && age < minDelayMs) {
          return { kind: 'done', data: latest.data as T };
        }
        if ((currentIsReload || !latest.hasData) && age < minDelayMs) {
          return { kind: 'wait', waitMs: minDelayMs - age };
        }
      } else {
        pendingBudgetReset = false;
      }

      const attemptNumber = (coord.entries.get(key)?.failureCount ?? 0) + 1;
      onAttemptStart?.(attemptNumber);

      const taskController = new AbortController();
      const onOuterAbort = () => taskController.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });

      let onTaskAbort: (() => void) | undefined;
      const abortPromise = new Promise<never>((_resolve, reject) => {
        onTaskAbort = () => reject(createAbortError());
        if (taskController.signal.aborted) {
          onTaskAbort();
        } else {
          taskController.signal.addEventListener('abort', onTaskAbort, { once: true });
        }
      });

      try {
        const result = await Promise.race([fetcher(taskController.signal), abortPromise]);
        if (!taskController.signal.aborted) {
          coord.entries.set(key, {
            completedAt: Date.now(),
            hasData: true,
            data: result,
            failureCount: 0,
            lastError: null,
          });
        }
        return { kind: 'done', data: result };
      } catch (err: unknown) {
        if (taskController.signal.aborted || isAbortError(err)) {
          throw err;
        }
        const errorObj = err instanceof Error ? err : new Error(String(err));
        const nextFailures = (coord.entries.get(key)?.failureCount ?? 0) + 1;
        coord.entries.set(key, {
          completedAt: Date.now(),
          hasData: false,
          data: null,
          failureCount: nextFailures,
          lastError: errorObj,
        });
        currentIsReload = false;
        currentForce = false;

        if (nextFailures < maxErrorAttempts) {
          return { kind: 'retry', waitMs: minDelayMs, error: errorObj, attempt: nextFailures };
        }
        return { kind: 'fail', error: errorObj };
      } finally {
        signal?.removeEventListener('abort', onOuterAbort);
        if (onTaskAbort) {
          taskController.signal.removeEventListener('abort', onTaskAbort);
        }
      }
    });

    if (outcome.kind === 'done') {
      return outcome.data;
    }
    if (outcome.kind === 'fail') {
      throw outcome.error;
    }
    if (outcome.kind === 'wait') {
      await abortableDelay(outcome.waitMs, signal);
      continue;
    }
    onAttemptError?.(outcome.error, outcome.attempt, maxErrorAttempts);
    await abortableDelay(outcome.waitMs, signal);
  }
}
