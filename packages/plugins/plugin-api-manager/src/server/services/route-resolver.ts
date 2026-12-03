/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Database, Model } from '@nocobase/database';
import { ERROR_CODES, type RouteDirection } from '../../constants';
import { ApimError } from './errors';

/**
 * Resolves the gateway route for an incoming request. Throws:
 * - 404 APIM_ROUTE_NOT_FOUND when no matching route exists or it is disabled
 * - 405 APIM_METHOD_NOT_ALLOWED when the route exists but the method differs
 */
export async function resolveGatewayRoute(
  db: Database,
  direction: RouteDirection,
  pathOrName: string,
  method: string,
): Promise<Model> {
  const repo = db.getRepository('apiRoutes');
  const filter =
    direction === 'inbound'
      ? { direction: 'inbound', inboundPath: pathOrName }
      : { direction: 'outbound', name: pathOrName };
  const route = await repo.findOne({ filter });
  if (!route || !route.get('enabled')) {
    throw new ApimError(ERROR_CODES.ROUTE_NOT_FOUND, 'Route not found', 404);
  }
  const routeMethod = String(route.get('method') ?? '').toUpperCase();
  const incomingMethod = method.toUpperCase();
  const methodAllowed = (direction === 'inbound' && routeMethod === 'ANY') || routeMethod === incomingMethod;
  if (!methodAllowed) {
    throw new ApimError(ERROR_CODES.METHOD_NOT_ALLOWED, 'Method not allowed for this route', 405, route);
  }
  return route;
}
