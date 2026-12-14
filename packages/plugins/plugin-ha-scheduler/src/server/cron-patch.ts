// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import type { Application } from '@nocobase/server';
import type { CronJobParameters } from 'cron';
import { cronLockKey, runWithDistributedLock } from './distributed-lock';

const PATCH_STATE = Symbol.for('plugin-ha-scheduler.cron-patch');
type CronManager = Application['cronJobManager'];
type AddJob = CronManager['addJob'];
type CronOptions = CronJobParameters & { haJobKey?: string };
type WrappedAddJob = AddJob & { [PATCH_STATE]?: { original: AddJob; owner: symbol } };

function jobIdentity(options: CronOptions): string {
  const explicit = options.haJobKey?.trim();
  if (explicit) return explicit;
  // Legacy jobs lack an ID. Use the callback and schedule, never a per-process registration counter.
  const tick = options.onTick;
  const source = typeof tick === 'function' ? Function.prototype.toString.call(tick) : String(tick);
  const fingerprint = JSON.stringify([options.cronTime, options.timeZone, source]);
  return 'legacy:' + createHash('sha256').update(fingerprint).digest('hex');
}

function withWrappedTick(app: Application, options: CronOptions, key: string): CronOptions {
  const original = options.onTick;
  if (typeof original !== 'function') return options;

  const wrapped = async function wrappedCronTick(this: unknown, ...args: unknown[]) {
    await runWithDistributedLock(
      app,
      { key, ttlMs: Number(process.env.HA_SCHEDULER_CRON_TTL_MS || 300_000) },
      async () => {
        await Promise.resolve(Reflect.apply(original, this, args));
      },
    );
  };

  return { ...options, onTick: wrapped };
}

export function installCronPatch(app: Application): () => void {
  const manager = app.cronJobManager as CronManager & { addJob: WrappedAddJob };
  const existing = manager.addJob as WrappedAddJob;
  const state = existing[PATCH_STATE];
  if (state) return () => undefined;

  const owner = Symbol('plugin-ha-scheduler');
  const original = existing;

  const patched = function patchedAddJob(this: CronManager, options: CronJobParameters) {
    const typed = options as CronOptions;
    const key = cronLockKey(app.name || 'main', jobIdentity(typed));
    return original.call(manager, withWrappedTick(app, typed, key) as CronJobParameters);
  } as WrappedAddJob;

  patched[PATCH_STATE] = { original, owner };
  manager.addJob = patched;
  app.logger.info('[ha-scheduler] distributed cron coordination enabled');

  return () => {
    const current = manager.addJob as WrappedAddJob;
    if (current[PATCH_STATE]?.owner === owner) {
      manager.addJob = original as WrappedAddJob;
    }
  };
}
