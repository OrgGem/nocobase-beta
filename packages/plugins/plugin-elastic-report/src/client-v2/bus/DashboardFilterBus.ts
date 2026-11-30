/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type {
  AutoRefreshInterval,
  RecordContextBinding,
  ReportFilterItem,
  ReportTimeRange,
  ScalarFilterValue,
  SharedDashboardState,
} from '../../shared/types';

interface FlowModelNodeLike {
  uid?: string;
  parent?: unknown;
}

const EMPTY_DASHBOARD_STATE: SharedDashboardState = Object.freeze({
  filters: [],
  refreshTick: 0,
  updatedAt: 0,
});

const scopes = new Map<string, SharedDashboardState>();
const listenersByScope = new Map<string, Set<() => void>>();

function notifyScope(scopeKey: string): void {
  const listeners = listenersByScope.get(scopeKey);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

export function resolveFlowRootScopeId(model?: FlowModelNodeLike, syncGroup?: string): string {
  let rootUid = '';
  let current: unknown = model;
  let guard = 0;
  while (current && typeof current === 'object' && guard < 32) {
    const node = current as FlowModelNodeLike;
    if (typeof node.uid === 'string' && node.uid) {
      rootUid = node.uid;
    }
    if (!node.parent) {
      break;
    }
    current = node.parent;
    guard++;
  }
  const baseScope = rootUid || (typeof window !== 'undefined' ? window.location.pathname : 'default-page');
  const cleanGroup = syncGroup?.trim();
  return cleanGroup ? `${baseScope}:${cleanGroup}` : baseScope;
}

export function getDashboardScopeState(scopeKey: string): SharedDashboardState {
  return scopes.get(scopeKey) ?? EMPTY_DASHBOARD_STATE;
}

export function patchDashboardScope(
  scopeKey: string,
  patch: {
    query?: string;
    timeRange?: ReportTimeRange;
    filters?: ReportFilterItem[];
    autoRefreshSec?: AutoRefreshInterval;
  },
): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  const next: SharedDashboardState = {
    ...prev,
    ...(patch.query !== undefined ? { query: patch.query } : {}),
    ...(patch.timeRange !== undefined ? { timeRange: patch.timeRange } : {}),
    ...(patch.filters !== undefined ? { filters: patch.filters } : {}),
    ...(patch.autoRefreshSec !== undefined ? { autoRefreshSec: patch.autoRefreshSec } : {}),
    updatedAt: Date.now(),
  };
  scopes.set(scopeKey, next);
  notifyScope(scopeKey);
}

export function upsertDashboardFilter(scopeKey: string, item: ReportFilterItem): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  const existingIdx = prev.filters.findIndex((f) => f.field === item.field && f.operator === item.operator);
  const withId: ReportFilterItem = {
    ...item,
    id: item.id ?? `shared-${Date.now()}`,
    enabled: true,
  };
  const nextFilters =
    existingIdx >= 0 ? prev.filters.map((f, idx) => (idx === existingIdx ? withId : f)) : [...prev.filters, withId];
  patchDashboardScope(scopeKey, { filters: nextFilters });
}

export function removeDashboardFilterByField(scopeKey: string, field: string): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  patchDashboardScope(scopeKey, {
    filters: prev.filters.filter((f) => f.field !== field),
  });
}

export function removeDashboardFilterAt(scopeKey: string, index: number): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  patchDashboardScope(scopeKey, {
    filters: prev.filters.filter((_, idx) => idx !== index),
  });
}

export function triggerDashboardRefresh(scopeKey: string): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  scopes.set(scopeKey, {
    ...prev,
    refreshTick: prev.refreshTick + 1,
    updatedAt: Date.now(),
  });
  notifyScope(scopeKey);
}

export function clearDashboardScope(scopeKey: string): void {
  if (!scopeKey) return;
  const prev = getDashboardScopeState(scopeKey);
  scopes.set(scopeKey, {
    filters: [],
    refreshTick: prev.refreshTick + 1,
    updatedAt: Date.now(),
  });
  notifyScope(scopeKey);
}

export function useDashboardScope(scopeKey?: string | null): SharedDashboardState {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!scopeKey) {
        return () => undefined;
      }
      let set = listenersByScope.get(scopeKey);
      if (!set) {
        set = new Set();
        listenersByScope.set(scopeKey, set);
      }
      set.add(onStoreChange);
      return () => {
        set?.delete(onStoreChange);
      };
    },
    [scopeKey],
  );

  const getSnapshot = useCallback(
    () => (scopeKey ? getDashboardScopeState(scopeKey) : EMPTY_DASHBOARD_STATE),
    [scopeKey],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function readNestedScalar(record: unknown, path: string): ScalarFilterValue | undefined {
  if (!record || typeof record !== 'object') return undefined;
  const parts = path.split('.').filter(Boolean);
  let cur: unknown = record;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  if (typeof cur === 'string' && cur.trim()) return cur.trim();
  if (typeof cur === 'number' && Number.isFinite(cur)) return cur;
  if (typeof cur === 'boolean') return cur;
  return undefined;
}

export function buildRecordContextFilters(
  bindings: RecordContextBinding[] | undefined,
  record: unknown,
): ReportFilterItem[] {
  if (!bindings || bindings.length === 0 || !record) return [];
  const items: ReportFilterItem[] = [];
  for (const binding of bindings) {
    const val = readNestedScalar(record, binding.recordFieldPath);
    if (val !== undefined) {
      items.push({
        id: `ctx-${binding.esField}`,
        field: binding.esField,
        operator: 'eq',
        value: val,
        enabled: true,
      });
    }
  }
  return items;
}

export function detectBrowserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
