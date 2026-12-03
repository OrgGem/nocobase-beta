/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { serialize } from 'cookie';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Context, Next } from 'koa';
import type { oidcClient } from './oidc';
import type { MoneyStore } from './store';
import type { ExpenseService, ExpenseRequest } from './expenses';
import { ExpenseError, uuidPattern } from './split';

interface Services {
  expenses: ExpenseService;
  origin: string;
  issuer: string;
  store: Pick<MoneyStore, 'ready' | 'login' | 'session' | 'revoke'>;
  oidc: ReturnType<typeof oidcClient>;
  account: (id: string) => Promise<{ name: string; passwordChangedAt: number } | undefined>;
}

const sessionCookie = '__Host-rpa_session';
const flowCookie = '__Host-rpa_flow';
// The public HTTPS origin terminates TLS before forwarding to the local HTTP listener.
function setCookie(ctx: Context, name: typeof sessionCookie | typeof flowCookie, value = '', maxAge = 0) {
  ctx.append(
    'Set-Cookie',
    serialize(name, value, { maxAge, secure: true, httpOnly: true, sameSite: 'lax', path: '/' }),
  );
}
const methods = new Map([
  ['/public', 'GET'],
  ['/health/live', 'GET'],
  ['/health/ready', 'GET'],
  ['/me', 'GET'],
  ['/auth/csrf', 'GET'],
  ['/auth/oidc/start', 'GET'],
  ['/auth/oidc/callback', 'GET'],
  ['/auth/logout', 'POST'],
]);

function csrfToken(sessionToken: string) {
  return createHash('sha256')
    .update('rpa-money:csrf:' + sessionToken)
    .digest('base64url');
}

export function moneyHttp(services: () => Services, translate: (key: string) => string) {
  return async (ctx: Context, next: Next) => {
    const route = ctx.path.slice('/api/rpa-money/v1'.length);
    const importRoute = /^\/api\/rpa-money\/internal\/v1\/ledgers\/([^/]+)\/imports\/vpbank-meals$/.exec(ctx.path);
    const importLedger = importRoute && uuidPattern.test(importRoute[1]) ? importRoute[1].toLowerCase() : undefined;
    const ledgerRoute =
      /^\/ledgers\/([^/]+)\/(members|expenses|balances|payment-batches|reports|imports|bank-profile|qr-quote|audit-events)(?:\/([^/]+)(?:\/allocations\/([^/]+)\/payment)?)?$/.exec(
        route,
      );
    const assignmentRoute = /^\/ledgers\/([^/]+)\/members\/([^/]+)\/(assignment-preview|assignment)$/.exec(route);
    const ledger = (ledgerRoute ?? assignmentRoute)?.[1].toLowerCase();
    const resource = ledgerRoute?.[2];
    const item = ledgerRoute?.[3]?.toLowerCase();
    const allocationId = ledgerRoute?.[4]?.toLowerCase();
    let method = importLedger ? 'POST' : methods.get(route);
    let action: ExpenseRequest['action'] | undefined;
    if (ledger && uuidPattern.test(ledger)) {
      if (resource === 'audit-events' && !item) {
        method = 'GET';
        action = 'audit';
      }
      if (resource === 'bank-profile' && !item) {
        method = 'GET, PUT, DELETE';
        action = ctx.method === 'GET' ? 'getProfile' : ctx.method === 'PUT' ? 'putProfile' : 'deleteProfile';
      }
      if (resource === 'qr-quote' && !item) {
        method = 'POST';
        action = 'qr';
      }
      if (resource === 'members' && item && !allocationId) {
        if (item === 'temporary') {
          method = 'POST';
          action = 'createTemporaryMember';
        } else if (uuidPattern.test(item)) {
          method = 'PATCH';
          action = 'updateMember';
        }
      }
      if (resource === 'imports' && !item) {
        method = 'GET';
        action = 'imports';
      }
      if (assignmentRoute && uuidPattern.test(assignmentRoute[2])) {
        method = 'POST';
        action = assignmentRoute[3] === 'assignment' ? 'assignMember' : 'previewAssignment';
      }
      if (resource === 'reports' && item === 'summary' && !allocationId) {
        method = 'GET';
        action = 'report';
      }
      if (resource === 'reports' && item === 'expense-overview' && !allocationId) {
        method = 'GET';
        action = 'expenseOverview';
      }
      if (resource === 'payment-batches' && !allocationId) {
        if (!item) {
          method = 'GET, POST';
          action = ctx.method === 'GET' ? 'batches' : 'createBatch';
        } else if (uuidPattern.test(item)) {
          method = 'GET';
          action = 'batch';
        }
      }
      if (resource === 'balances' && !item) {
        method = 'GET';
        action = 'balances';
      }
      if (resource === 'members' && !item) {
        method = 'GET';
        action = 'members';
      }
      if (resource === 'expenses') {
        if (allocationId) {
          if (uuidPattern.test(item) && uuidPattern.test(allocationId)) {
            method = 'PUT';
            action = 'payment';
          }
        } else if (!item) {
          method = 'GET, POST';
          action = ctx.method === 'GET' ? 'list' : 'create';
        } else if (item === 'split-preview') {
          method = 'POST';
          action = 'preview';
        } else if (uuidPattern.test(item)) {
          method = 'GET, PUT, DELETE';
          action = ctx.method === 'GET' ? 'get' : ctx.method === 'DELETE' ? 'delete' : 'update';
        }
      }
    }
    if ((!ctx.path.startsWith('/api/rpa-money/v1/') && !importLedger) || !method) return next();
    ctx.withoutDataWrapping = true;
    const requestId = randomUUID();
    ctx.set('X-RPA-Money-API', '1');
    ctx.set('X-Request-Id', requestId);
    ctx.set('Cache-Control', 'no-store');
    ctx.set('Referrer-Policy', 'no-referrer');
    function problem(status: number, code: string, field?: string) {
      ctx.status = status;
      ctx.type = 'application/problem+json';
      const title = translate(code);
      ctx.body = {
        type: 'about:blank',
        title,
        status,
        code,
        requestId,
        ...(field ? { fieldErrors: [{ field, code, message: title }] } : {}),
      };
    }
    if (!method.split(', ').includes(ctx.method)) {
      ctx.set('Allow', method);
      return problem(405, 'METHOD_NOT_ALLOWED');
    }
    if (route === '/health/live') {
      ctx.body = { status: 'ok' };
      return;
    }
    try {
      const api = services();
      if (importLedger) {
        if (!ctx.is('application/json')) return problem(400, 'INVALID_JSON');
        const result = await api.expenses.importMeal(
          importLedger,
          ctx.get('Authorization'),
          ctx.get('Idempotency-Key'),
          ctx.request.body,
          requestId,
        );
        if (result.status === 409) return problem(409, 'IMPORT_KEY_CONFLICT');
        ctx.body = result.body;
        ctx.status = result.status;
        return;
      }
      if (route === '/health/ready') {
        if (!(await api.store.ready())) return problem(503, 'UNAVAILABLE');
        ctx.body = { status: 'ready' };
        return;
      }
      if (route === '/public') {
        ctx.body = { oidcEnabled: true, localAuthEnabled: false };
        return;
      }
      if (route === '/auth/oidc/start') {
        const flow = await api.oidc.start(ctx.query.returnTo);
        setCookie(ctx, flowCookie, flow.browser, 300);
        ctx.redirect(flow.url);
        ctx.status = 303;
        return;
      }
      const token = ctx.cookies.get(sessionCookie, { signed: false }) || '';
      if (route === '/auth/oidc/callback') {
        const binding = ctx.cookies.get(flowCookie, { signed: false }) || '';
        setCookie(ctx, flowCookie);
        const identity = await api.oidc.finish(ctx.querystring, binding);
        if (!identity) return problem(401, 'OIDC_FAILED');
        const account = await api.account(identity.accountId);
        if (!account) return problem(401, 'OIDC_FAILED');
        const fresh = await api.store.login(identity.accountId, account.name, api.issuer, token);
        setCookie(ctx, sessionCookie, fresh, 8 * 3600);
        ctx.redirect(new URL(identity.returnTo, api.origin).href);
        ctx.status = 303;
        return;
      }
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return problem(401, 'UNAUTHENTICATED');
      const person = await api.store.session(token, api.issuer);
      if (!person) return problem(401, 'UNAUTHENTICATED');
      const account = await api.account(person.accountId);
      if (!account || account.passwordChangedAt > person.createdAt.getTime()) {
        await api.store.revoke(token);
        setCookie(ctx, sessionCookie);
        return problem(401, 'UNAUTHENTICATED');
      }
      if (route === '/me') {
        ctx.body = { userId: person.userId, displayName: person.displayName, memberships: person.memberships };
        return;
      }
      const csrf = csrfToken(token);
      if (route === '/auth/csrf') {
        ctx.body = { token: csrf };
        return;
      }
      const submitted = new TextEncoder().encode(ctx.get('X-CSRF-Token'));
      if (
        ctx.method !== 'GET' &&
        (ctx.get('Origin') !== api.origin ||
          submitted.length !== csrf.length ||
          !timingSafeEqual(submitted, new TextEncoder().encode(csrf)))
      ) {
        return problem(403, 'CSRF_FAILED');
      }
      if (action && ledger) {
        if (
          (action === 'delete' || action === 'deleteProfile') &&
          (ctx.request.length > 0 || ctx.get('Transfer-Encoding'))
        )
          return problem(400, 'INVALID_EXPENSE');
        if ((ctx.method === 'PUT' || ctx.method === 'POST' || ctx.method === 'PATCH') && !ctx.is('application/json'))
          return problem(400, 'INVALID_JSON');
        const expenseId =
          action === 'preview'
            ? ctx.query.expenseId
            : action === 'get' || action === 'update' || action === 'delete' || action === 'payment'
              ? item
              : undefined;
        if (expenseId !== undefined && (typeof expenseId !== 'string' || !uuidPattern.test(expenseId)))
          return problem(400, 'INVALID_QUERY');
        const result = await api.expenses.run({
          action,
          ledger,
          actor: person.userId,
          allocationId,
          memberId: action === 'updateMember' ? item : assignmentRoute?.[2].toLowerCase(),
          batchId: action === 'batch' ? item : undefined,
          expenseId: typeof expenseId === 'string' ? expenseId.toLowerCase() : undefined,
          body: ctx.request.body,
          key: ctx.get('Idempotency-Key'),
          ifMatch: ctx.get('If-Match'),
          ifNoneMatch: ctx.get('If-None-Match'),
          requestId,
          query: ctx.query,
          limit: ctx.query.limit,
          cursor: ctx.query.cursor,
        });
        ctx.body = result.body;
        ctx.status = result.status;
        if (result.revision) ctx.set('ETag', '"' + result.revision + '"');
        return;
      }
      await api.store.revoke(token);
      setCookie(ctx, sessionCookie);
      ctx.status = 204;
    } catch (error) {
      if (error instanceof ExpenseError) return problem(error.status, error.code, error.field);
      return problem(503, 'UNAVAILABLE');
    }
  };
}
