/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Context, Next } from '@nocobase/actions';
import type { Repository } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { getWorkflowService, requestBuild } from '../workflow-domain';

import {
  COLLECTION_NAME,
  MAX_COLLECTIONS,
  MAX_REQUIREMENT_CHARS,
  MIN_COLLECTIONS,
  PLUGIN_NAME,
} from '../../shared/constants';

/**
 * The raw, untrusted shape of `ctx.action.params.values` for the build action.
 * Every field is typed as `unknown` because it arrives from the client and must
 * be narrowed/validated before use.
 */
interface BuildActionParamsValues {
  requirement?: unknown;
  collections?: unknown;
  dataSource?: unknown;
  llmService?: unknown;
  model?: unknown;
  primaryCollection?: unknown;
}

/**
 * The validated build input, produced after {@link build} narrows and checks
 * the raw `ctx.action.params.values`.
 */
interface ValidatedBuildInput {
  requirement: string;
  collections: string[];
  dataSource: string;
  primaryCollection: string;
  llmService: string;
  model: string;
}

function getCurrentRoles(ctx: Context): string[] {
  const roles = (ctx.state as { currentRoles?: unknown })?.currentRoles;
  return Array.isArray(roles) ? roles.filter((role): role is string => typeof role === 'string') : [];
}

function t(ctx: Context, key: string, options?: Record<string, unknown>): string {
  return ctx.t(key, { ns: PLUGIN_NAME, ...options });
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function getRecordCollections(record: { get(key: string): unknown }): string[] {
  return readStringArray(record.get('collections'));
}

function getRecordCreatedById(record: { get(key: string): unknown }): string | number | null {
  const direct = record.get('createdById');
  if (typeof direct === 'string' || typeof direct === 'number') {
    return direct;
  }
  const createdBy = record.get('createdBy');
  if (createdBy && typeof createdBy === 'object') {
    const id = (createdBy as { id?: unknown }).id;
    if (typeof id === 'string' || typeof id === 'number') {
      return id;
    }
  }
  return null;
}

function getCurrentUserId(ctx: Context): string | number | null {
  const id = ctx.auth?.user?.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

function sameId(left: string | number | null, right: string | number | null): boolean {
  return left !== null && right !== null && String(left) === String(right);
}

function assertBuildRecordAccess(ctx: Context, record: { get(key: string): unknown }): void {
  const roles = getCurrentRoles(ctx);
  if (roles.includes('root')) {
    return;
  }
  if (sameId(getRecordCreatedById(record), getCurrentUserId(ctx))) {
    return;
  }
  const collections = getRecordCollections(record);
  if (collections.length === 0) {
    ctx.throw(403, t(ctx, 'You do not have permission to read this build'));
  }
  assertCollectionPermissions(ctx, collections);
}

/** Narrow an unknown value to a non-empty trimmed string, or `undefined`. */
function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Validate the raw action params and return a typed, normalized build input.
 * Validation failures raise `ctx.throw(...)`, which terminates the request.
 */
function validateInput(ctx: Context, values: BuildActionParamsValues): ValidatedBuildInput {
  // Req 1.4 / 1.6 — collections must be a non-empty string array within bounds.
  if (!Array.isArray(values.collections)) {
    ctx.throw(400, t(ctx, 'At least one collection is required'));
  }
  const collections = values.collections.filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0,
  );
  if (collections.length < MIN_COLLECTIONS) {
    ctx.throw(400, t(ctx, 'At least one collection is required'));
  }
  if (collections.length > MAX_COLLECTIONS) {
    ctx.throw(400, t(ctx, 'A maximum of {{max}} collections can be selected', { max: MAX_COLLECTIONS }));
  }

  // Req 3.2 / 3.3 — requirement must be a non-empty, length-bounded string.
  const requirement = asNonEmptyString(values.requirement);
  if (!requirement) {
    ctx.throw(400, t(ctx, 'A requirement is required'));
  }
  if (requirement.length > MAX_REQUIREMENT_CHARS) {
    ctx.throw(400, t(ctx, 'The requirement must be {{max}} characters or fewer', { max: MAX_REQUIREMENT_CHARS }));
  }

  // Req 4.3 — both an LLM service and a model must be selected.
  const llmService = asNonEmptyString(values.llmService);
  const model = asNonEmptyString(values.model);
  if (!llmService || !model) {
    ctx.throw(400, t(ctx, 'An LLM service and model are required'));
  }

  const dataSource = asNonEmptyString(values.dataSource) ?? 'main';
  const primaryCollection = asNonEmptyString(values.primaryCollection) ?? collections[0];

  return { requirement, collections, dataSource, primaryCollection, llmService, model };
}

/**
 * Enforce per-collection `list` permission for the current role(s).
 * Denies the request with 403 when any selected collection is not listable.
 * Req 13.2 / 13.4.
 */
function assertCollectionPermissions(ctx: Context, collections: string[]): void {
  const roles = getCurrentRoles(ctx);
  // The built-in `root` role bypasses ACL checks (consistent with other plugins).
  if (roles.includes('root')) {
    return;
  }
  const app = ctx.app as Application;
  for (const collection of collections) {
    const allowed = app.acl.can({ roles, resource: collection, action: 'list' });
    if (!allowed) {
      ctx.throw(403, t(ctx, 'You do not have permission to read collection "{{collection}}"', { collection }));
    }
  }
}

/**
 * `aiVisualizationBuilds:build` — validate the request, create a build record
 * in the `queued` phase, submit its native workflow request, and return the record id
 * immediately so the UI never blocks (Req 10.1).
 */
export async function build(ctx: Context, next: Next): Promise<void> {
  const params = ctx.action.params as { values?: BuildActionParamsValues };
  const values = params.values ?? {};

  const input = validateInput(ctx, values);
  assertCollectionPermissions(ctx, input.collections);

  const record = await requestBuild(getWorkflowService(ctx.app as Application), {
    ...input,
    createdById: ctx.auth?.user?.id ?? null,
  });

  ctx.body = {
    id: record.get('id'),
    status: 'building',
    buildPhase: 'queued',
  };
  await next();
}

/* --------------------------------------------------------------------------
 * The `retry` and `getResult` actions.
 * ----------------------------------------------------------------------- */

/** Narrow `ctx.action.params.filterByTk` to a usable record id, or throw 400. */
function getFilterByTk(ctx: Context): string | number {
  const filterByTk = (ctx.action.params as { filterByTk?: unknown }).filterByTk;
  if (typeof filterByTk === 'number') {
    return filterByTk;
  }
  if (typeof filterByTk === 'string' && filterByTk.trim().length > 0) {
    return filterByTk;
  }
  ctx.throw(400, t(ctx, 'A build id is required'));
}

/**
 * `aiVisualizationBuilds:retry` — re-queue an existing build with the SAME
 * inputs (requirement/collections/dataSource/llmService/model are left intact)
 * and a fresh `buildRunId`. The new run identity supersedes any in-flight run
 * via the stale-run guard. Prior outputs and worker bookkeeping are cleared so
 * the record starts a clean `queued` cycle (Req 12.3). Returns the record id.
 */
export async function retry(ctx: Context, next: Next): Promise<void> {
  const filterByTk = getFilterByTk(ctx);
  const repository = ctx.db.getRepository(COLLECTION_NAME) as Repository;
  const record = await repository.findById(filterByTk);
  if (!record) {
    ctx.throw(404, t(ctx, 'Build record not found'));
  }
  assertBuildRecordAccess(ctx, record);

  await requestBuild(getWorkflowService(ctx.app as Application), {}, filterByTk);

  ctx.body = {
    id: record.get('id'),
    status: 'building',
    buildPhase: 'queued',
  };
  await next();
}

/**
 * `aiVisualizationBuilds:getResult` — the client's polling endpoint. Returns
 * the current phase/status plus the generated outputs for a single build
 * (Req 9.4). Responds 404 when the record does not exist.
 */
export async function getResult(ctx: Context, next: Next): Promise<void> {
  const filterByTk = getFilterByTk(ctx);
  const repository = ctx.db.getRepository(COLLECTION_NAME) as Repository;
  const record = await repository.findById(filterByTk);
  if (!record) {
    ctx.throw(404, t(ctx, 'Build record not found'));
  }
  assertBuildRecordAccess(ctx, record);

  ctx.body = {
    id: record.get('id'),
    status: record.get('status'),
    buildPhase: record.get('buildPhase'),
    blockSchema: record.get('blockSchema'),
    blockSpec: record.get('blockSpec'),
    adjustments: record.get('adjustments'),
    usedFallback: record.get('usedFallback'),
    errorMessage: record.get('errorMessage'),
  };
  await next();
}
