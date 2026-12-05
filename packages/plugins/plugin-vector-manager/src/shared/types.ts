/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export interface Api {
  request(options: {
    url: string;
    method?: string;
    params?: Record<string, unknown>;
    data?: Record<string, unknown>;
  }): Promise<{ data: unknown }>;
}

export interface LogRow {
  id: string;
  timestamp: string;
  received_at: string;
  container: string;
  service: string;
  level: string;
  stream: string;
  message: string;
  metadata: Record<string, string>;
}

export interface AuditRow {
  request_id: string;
  created_at: string;
  actor: string;
  operation: string;
  status: string;
  detail?: string;
}

export interface Overview {
  configured: boolean;
  reachable: boolean;
  vectorHealthy: boolean;
  metricsAvailable: boolean;
  metrics: { name: string; component: string; value: number }[];
  summary: { total: number; errors: number; latest: string | null };
  logBytes: string;
  retentionDays: number;
}

export interface ConnectionState {
  configured: boolean;
  apiUrl: string;
  metricsUrl: string;
  hasIngestToken: boolean;
  ingestSource: 'nocobase-env' | 'database' | 'none';
  ingestEndpoint: string;
  revision: number;
  source: string;
  envVariables: string[];
  legacyRollbackPreserved?: boolean;
}

export interface ConfigRevisionRow {
  request_id: string;
  revision: number;
  actor: string;
  operation: string;
  hash: string;
  status: string;
  created_at: string;
}

export interface ConfigurationState {
  yaml: string;
  hash: string;
  revision: number;
  status: string;
  updatedAt: string | null;
  updatedBy: string | null;
  history: ConfigRevisionRow[];
}

export function unwrap<T>(response: { data: unknown }): T {
  const body = response.data;
  if (body && typeof body === 'object' && 'data' in body) return body.data as T;
  return body as T;
}

export function unwrapList<T>(response: { data: unknown }): { rows: T[]; nextCursor: string | null } {
  // NocoBase wraps a handler's { rows, ...metadata } as { data: rows, meta: metadata }.
  const body = response.data as { data: T[]; meta?: { nextCursor?: string | null } };
  return { rows: body.data || [], nextCursor: body.meta?.nextCursor ?? null };
}
