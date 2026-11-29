// SPDX-License-Identifier: Apache-2.0

import type { ApiRequest } from './database-plus';

export interface CursorPage<T> {
  rows: T[];
  nextCursor: string | null;
  hasNext: boolean;
  limit: number;
  sort: string[];
  mode: 'keyset' | 'cursor';
  seekValues?: Record<string, unknown> | null;
}

export interface CursorPageRequest {
  collection: string;
  dataSource?: string;
  filter?: Record<string, unknown>;
  fields?: string[];
  appends?: string[];
  except?: string[];
  sort?: string[];
  limit?: number;
  mode?: 'keyset' | 'cursor';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function normalizeCursorPage<T>(response: unknown): CursorPage<T> {
  let payload: unknown = response;
  if (isRecord(payload) && isRecord(payload.data) && ('data' in payload.data || 'rows' in payload.data)) {
    payload = payload.data;
  }

  if (isRecord(payload) && Array.isArray(payload.rows)) {
    return {
      rows: payload.rows as T[],
      nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
      hasNext: Boolean(payload.hasNext),
      limit: typeof payload.limit === 'number' ? payload.limit : payload.rows.length,
      sort: Array.isArray(payload.sort) ? payload.sort.map(String) : ['id'],
      mode: payload.mode === 'keyset' ? 'keyset' : 'cursor',
      ...(isRecord(payload.seekValues) || payload.seekValues === null
        ? { seekValues: payload.seekValues as Record<string, unknown> | null }
        : {}),
    };
  }

  if (isRecord(payload) && Array.isArray(payload.data)) {
    const meta = isRecord(payload.meta) ? payload.meta : {};
    return {
      rows: payload.data as T[],
      nextCursor: typeof meta.nextCursor === 'string' ? meta.nextCursor : null,
      hasNext: Boolean(meta.hasNext),
      limit: typeof meta.limit === 'number' ? meta.limit : payload.data.length,
      sort: Array.isArray(meta.sort) ? meta.sort.map(String) : ['id'],
      mode: meta.mode === 'keyset' ? 'keyset' : 'cursor',
      ...(isRecord(meta.seekValues) || meta.seekValues === null
        ? { seekValues: meta.seekValues as Record<string, unknown> | null }
        : {}),
    };
  }

  return {
    rows: [],
    nextCursor: null,
    hasNext: false,
    limit: 50,
    sort: ['id'],
    mode: 'cursor',
  };
}

export async function fetchCursorPage<T = Record<string, unknown>>(
  api: ApiRequest,
  params: Record<string, unknown>,
): Promise<CursorPage<T>> {
  const response = await api.request({
    url: 'databasePlusManager:cursor',
    method: 'post',
    data: params,
  });
  return normalizeCursorPage<T>(response);
}

export function createCursorPager<T>(
  request: (params: Record<string, unknown>) => Promise<CursorPage<T> | unknown>,
  base: CursorPageRequest,
) {
  let cursor: string | null = null;
  let signature = JSON.stringify(base);

  return {
    async reset() {
      cursor = null;
      signature = JSON.stringify(base);
    },
    async next(): Promise<CursorPage<T>> {
      const nextSignature = JSON.stringify(base);
      if (nextSignature !== signature) {
        cursor = null;
        signature = nextSignature;
      }
      const raw = await request({
        ...base,
        paginationMode: base.mode ?? 'cursor',
        cursor,
      });
      const page = normalizeCursorPage<T>(raw);
      cursor = page.nextCursor;
      return page;
    },
  };
}
