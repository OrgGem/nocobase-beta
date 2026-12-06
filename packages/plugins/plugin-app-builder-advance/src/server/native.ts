/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { Auth } from '@nocobase/auth';
import type { Model } from '@nocobase/database';
import { AsyncLocalStorage } from 'node:async_hooks';
import inject from 'light-my-request';
import {} from 'node:http';
import type { IncomingMessage } from 'node:http';
import { array, object } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { fault, hash } from './contracts';
import type { Actor } from './contracts';

const privateTables = new Set([
  'appBuilderPlans',
  'appBuilderPolicies',
  'appBuilderWorkflows',
  'appBuilderGrants',
  'appBuilderExecutions',
]);
export function currentActor(ctx: Context): Actor {
  const id = ctx.state.currentUser?.id;
  const role = ctx.state.currentRole;
  if (id == null || !role || role === 'anonymous') fault('Authentication required', 401);
  const roles = [...new Set<string>(ctx.state.currentRoles?.length ? ctx.state.currentRoles : [role])].sort();
  return { id: String(id), role, roles };
}
export type Principal = {
  actor: Actor;
  headers: Record<string, string>;
  source: 'session' | 'delegated' | 'execution';
};
export function principal(ctx: Context): Principal {
  const headers: Record<string, string> = {};
  for (const name of [
    'authorization',
    'cookie',
    'x-csrf-token',
    'x-authenticator',
    'x-timezone',
    'x-locale',
    'x-app',
  ]) {
    const value = ctx.get(name);
    if (value) headers[name] = value;
  }
  return { actor: currentActor(ctx), headers, source: 'session' };
}
type RequestGuard = { principal: Principal; fields: string[]; verified: boolean };
const requests = new WeakMap<IncomingMessage, RequestGuard>();
const executionAuth = 'app-builder-execution';
class ExecutionAuth extends Auth {
  set user(value: Model) {
    this.ctx.state.currentUser = value;
  }
  get user(): Model {
    return this.ctx.state.currentUser;
  }
  async skipCheck() {
    return false;
  }
  async checkToken(): Promise<never> {
    return fault('Execution actor unavailable', 403);
  }
  async check(): Promise<Model> {
    const grant = requests.get(this.ctx.req)?.principal;
    if (grant?.source !== 'execution') fault('Execution actor unavailable', 403);
    const user = await this.ctx.app.db.getRepository('users').findOne({ filterByTk: grant.actor.id });
    if (!user || user.get('disabled') === true || user.get('active') === false)
      fault('Execution actor unavailable', 403);
    return user;
  }
}
export const originatingAction = new AsyncLocalStorage<{ actor: Actor; collection: string; dataSource: string }>();
export const chatRequests = new AsyncLocalStorage<Context>();
export const toolTurns = new WeakMap<Context, string>();
export function fieldsAllowed(params: Dict, wanted: string[], action: string) {
  const allow = action === 'update' ? params.whitelist : params.fields;
  const deny = array(params.blacklist);
  if (wanted.some((name) => (Array.isArray(allow) && !allow.includes(name)) || deny.includes(name)))
    fault('Field access denied', 403);
}
export function installRequestChecks(app: Application) {
  app.db.on('aiMessages.afterCreate', (model: Model) => {
    const ctx = chatRequests.getStore();
    if (ctx && model.get('role') === 'user' && model.get('sessionId') === ctx.action.params.values?.sessionId)
      toolTurns.set(ctx, String(model.get('messageId')));
  });
  app.authManager.registerTypes(executionAuth, { auth: ExecutionAuth, hidden: true });
  app.authManager.registerBuiltInAuthenticator({ name: executionAuth, authType: executionAuth, options: {} });
  app.dataSourceManager.use(
    async (ctx, next) => {
      if (
        String(ctx.action.resourceName)
          .split('.')
          .some((name) => privateTables.has(name))
      )
        fault('Private builder resource', 403);
      const guard = requests.get(ctx.req);
      if (guard) {
        const actual = currentActor(ctx);
        if (
          hash(actual) !== hash(guard.principal.actor) ||
          (guard.principal.source === 'delegated' && ctx.state.authTokenRole !== actual.role)
        )
          fault('Effective role changed', 403);
        fieldsAllowed(ctx.action.params, guard.fields, ctx.action.actionName);
        guard.verified = true;
      }
      if (ctx.action.resourceName === 'aiConversations') return chatRequests.run(ctx, next);
      if (ctx.state.currentUser?.id && ctx.state.currentRole && ['create', 'update'].includes(ctx.action.actionName)) {
        return originatingAction.run(
          {
            actor: currentActor(ctx),
            collection: ctx.action.resourceName,
            dataSource: ctx.get('x-data-source') || 'main',
          },
          next,
        );
      }
      return next();
    },
    { tag: 'appBuilderRequestGuard', after: ['acl', 'setCurrentRole'], before: 'default' },
  );
}
export type NativeCall = {
  resource: string;
  action: string;
  post?: boolean;
  query?: Dict;
  body?: Dict;
  source?: string;
  fields?: string[];
};
export async function native(app: Application, user: Principal, call: NativeCall): Promise<unknown> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (Array.isArray(value)) for (const item of value) query.append(key + '[]', String(item));
    else if (value != null) query.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const manager = app.dataSourceManager.get(call.source ?? 'main')?.resourceManager;
  if (!manager) fault('Collection unavailable', 404);
  const prefix = String(manager.options.prefix ?? '').replace(/^\/+|\/+$/g, '');
  const url = '/' + (prefix ? prefix + '/' : '') + call.resource + ':' + call.action + (query.size ? '?' + query : '');
  const guard: RequestGuard = { principal: user, fields: call.fields ?? [], verified: false };
  const callback = app.callback();
  const response = await inject(
    (req, res) => {
      requests.set(req, guard);
      return callback(req, res);
    },
    {
      method: call.post ? 'POST' : 'GET',
      url,
      headers: {
        ...user.headers,
        ...(user.source === 'execution' ? { 'x-authenticator': executionAuth } : {}),
        'x-role': user.actor.role,
        'x-data-source': call.source ?? 'main',
        accept: 'application/json',
      },
      ...(call.post ? { payload: call.body ?? {} } : {}),
    },
  );
  if (response.statusCode < 200 || response.statusCode >= 300) {
    if (response.statusCode === 401 || response.statusCode === 403) fault('Native action denied', response.statusCode);
    if (response.statusCode === 404) fault('Target unavailable', 404);
    fault('Native action rejected', response.statusCode >= 500 ? 502 : 400);
  }
  if (!guard.verified) fault('Authenticated action unavailable', 403);
  if (!response.payload) return null;
  const payload: unknown = response.json();
  return Object.hasOwn(object(payload), 'data') ? object(payload).data : payload;
}
