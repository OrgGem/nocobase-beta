/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { RESERVED_PG_SCHEMAS } from '../constants';
import type { TestTenantRecord } from '../types';

export function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

export function errorText(error: unknown): string {
  const resp = (error as { response?: { data?: { errors?: Array<{ message?: string }> } } })?.response;
  const serverMessage = resp?.data?.errors?.[0]?.message;
  if (serverMessage) return serverMessage;
  return error instanceof Error ? error.message : String(error);
}

export function formatJson(value: unknown): string {
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Parses a JSON text field; empty input yields the fallback. Throws with a readable message on invalid JSON. */
export function parseJsonText<T>(raw: unknown, fallback: T): T {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return fallback;
  if (typeof raw !== 'string') return raw as T;
  return JSON.parse(raw) as T;
}

export function resolveWorkflowCanvasHref(workflowId: number): string {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    const pathname = window.location.pathname;
    if (pathname === '/v' || pathname.startsWith('/v/')) {
      return `/v/admin/settings/workflow/workflows/${workflowId}`;
    }
  }
  return `/admin/settings/workflow/workflows/${workflowId}`;
}

export const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
export const PG_SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export function isReservedSchema(name: string): boolean {
  return RESERVED_PG_SCHEMAS.has(name) || name.startsWith('pg_');
}

export function hasRunnerConnector(tenant: Partial<TestTenantRecord>): boolean {
  return Boolean(tenant.executionWorkflowKey || tenant.runnerWebhookUrl || tenant.playwrightStackId);
}

export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${Math.round(sec * 10) / 10}s`;
  return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

export interface RunnerWorkflowMetaItem {
  id: number;
  key: string;
  title: string;
  enabled: boolean;
}

export interface IntegrationsMetaPayload {
  gitRepos: Array<{ id: number; name: string; defaultBranch: string }>;
  portainerPipelines: Array<{ id: number; name: string; branch: string }>;
  runnerWorkflows: RunnerWorkflowMetaItem[];
}

export const EMPTY_INTEGRATIONS: IntegrationsMetaPayload = {
  gitRepos: [],
  portainerPipelines: [],
  runnerWorkflows: [],
};
