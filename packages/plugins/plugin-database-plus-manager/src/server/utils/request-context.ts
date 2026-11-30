// SPDX-License-Identifier: Apache-2.0

import { AsyncLocalStorage } from 'node:async_hooks';

export interface ActiveRequestTraceContext {
  reqId: string;
  dataSourceKey: string;
  userId?: string | number | null;
  username?: string;
  method?: string;
  path?: string;
  collectionName?: string;
  actionName?: string;
}

export const requestTraceStorage = new AsyncLocalStorage<ActiveRequestTraceContext>();
const internalLogWriteStorage = new AsyncLocalStorage<boolean>();

export function getActiveRequestTraceContext(): ActiveRequestTraceContext | undefined {
  return requestTraceStorage.getStore();
}

export function isInternalLogWrite(): boolean {
  return internalLogWriteStorage.getStore() === true;
}

export function runInternalLogWrite<T>(fn: () => T): T {
  return internalLogWriteStorage.run(true, fn);
}
