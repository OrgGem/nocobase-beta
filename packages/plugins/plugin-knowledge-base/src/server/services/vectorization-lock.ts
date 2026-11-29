/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ILock } from '@nocobase/lock-manager';

const LEASE_MS = 30_000;

export class VectorizationBusy extends Error {
  constructor() {
    super('KB_BUSY');
    this.name = 'VectorizationBusy';
  }
}

/** A dead worker must release its lease promptly; live provider calls renew it without extending crash recovery. */
export async function withVectorizationLock<T>(
  lock: ILock,
  work: (assertOwned: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const release = await lock.acquire(LEASE_MS);
  let deadline = Date.now() + LEASE_MS;
  let lost = false;
  let renewal: Promise<void> | undefined;
  const assertOwned = async () => {
    if (lost || Date.now() >= deadline) {
      lost = true;
      throw new VectorizationBusy();
    }
    if (!renewal) {
      renewal = Promise.resolve()
        // Local locks expose extend; the portal Redis handle renews its owner token through acquire.
        .then(() => (lock.extend ? lock.extend(LEASE_MS) : lock.acquire(LEASE_MS)))
        .then(() => {
          deadline = Date.now() + LEASE_MS;
        })
        .catch(() => {
          lost = true;
          throw new VectorizationBusy();
        })
        .finally(() => {
          renewal = undefined;
        });
    }
    await renewal;
  };
  const timer = setInterval(() => {
    assertOwned().catch(() => {});
  }, LEASE_MS / 3);
  timer.unref();
  try {
    return await work(assertOwned);
  } finally {
    clearInterval(timer);
    await renewal?.catch(() => {});
    await release();
  }
}
