/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockServer } from '@nocobase/test';
import { resolveGatewayRoute } from '../services/route-resolver';
import { ApimError } from '../services/errors';
import { createTestApp, createTestRoute } from './helpers';

describe('route-resolver resolveGatewayRoute', () => {
  let app: MockServer;

  beforeAll(async () => {
    app = await createTestApp();
    await createTestRoute(app, { name: 'in-orders', direction: 'inbound', inboundPath: 'orders', method: 'POST' });
    await createTestRoute(app, {
      name: 'in-disabled',
      direction: 'inbound',
      inboundPath: 'disabled-path',
      method: 'POST',
      enabled: false,
    });
    await createTestRoute(app, { name: 'out-partner', direction: 'outbound', method: 'PUT' });
    await createTestRoute(app, {
      name: 'in-any-proxy',
      direction: 'inbound',
      inboundPath: 'proxy-any',
      method: 'ANY',
    });
  }, 300000);

  afterAll(async () => {
    await app?.destroy();
  });

  it('matches an inbound route by path and method', async () => {
    const route = await resolveGatewayRoute(app.db, 'inbound', 'orders', 'POST');
    expect(route.get('name')).toBe('in-orders');
  });

  it('is case-insensitive on method', async () => {
    const route = await resolveGatewayRoute(app.db, 'inbound', 'orders', 'post');
    expect(route.get('name')).toBe('in-orders');
  });

  it('throws a 405 ApimError with APIM_METHOD_NOT_ALLOWED and matched route attached on method mismatch', async () => {
    let caught: unknown;
    try {
      await resolveGatewayRoute(app.db, 'inbound', 'orders', 'GET');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApimError);
    const apimErr = caught as ApimError;
    expect(apimErr.httpStatus).toBe(405);
    expect(apimErr.code).toBe('APIM_METHOD_NOT_ALLOWED');
    expect(apimErr.route?.get('name')).toBe('in-orders');
  });

  it('throws a 404 ApimError with APIM_ROUTE_NOT_FOUND for unknown paths', async () => {
    await expect(resolveGatewayRoute(app.db, 'inbound', 'nope', 'POST')).rejects.toMatchObject({
      name: 'ApimError',
      httpStatus: 404,
      code: 'APIM_ROUTE_NOT_FOUND',
    });
  });

  it('throws a 404 ApimError with APIM_ROUTE_NOT_FOUND for disabled routes', async () => {
    await expect(resolveGatewayRoute(app.db, 'inbound', 'disabled-path', 'POST')).rejects.toMatchObject({
      name: 'ApimError',
      httpStatus: 404,
      code: 'APIM_ROUTE_NOT_FOUND',
    });
  });

  it('matches an outbound route by name', async () => {
    const route = await resolveGatewayRoute(app.db, 'outbound', 'out-partner', 'PUT');
    expect(route.get('inboundPath')).toBeFalsy();
  });

  it('does not match outbound names for inbound lookups', async () => {
    await expect(resolveGatewayRoute(app.db, 'inbound', 'out-partner', 'PUT')).rejects.toBeInstanceOf(ApimError);
  });

  it('matches an inbound ANY route across all HTTP methods', async () => {
    for (const verb of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const route = await resolveGatewayRoute(app.db, 'inbound', 'proxy-any', verb);
      expect(route.get('name')).toBe('in-any-proxy');
    }
  });
});
