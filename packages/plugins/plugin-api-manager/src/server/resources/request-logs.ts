/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type { Handlers } from '@nocobase/resourcer';
import type { Application } from '@nocobase/server';
import { matchesHeaderFilter } from '../services/request-logger';

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(max, Math.floor(parsed));
}

function sanitizeLogModel(model: Model): Record<string, unknown> {
  const json = model.toJSON() as Record<string, unknown>;
  delete json.headersSearchText;
  return json;
}

function buildHeaderSqlPreFilter(rawHeaderName?: string, rawHeaderValue?: string): Record<string, unknown> | null {
  const nameFilter = (rawHeaderName ?? '').trim().toLowerCase().replace(/:$/, '');
  const valueFilter = (rawHeaderValue ?? '').trim().toLowerCase();
  if (!nameFilter && !valueFilter) return null;

  const clauses: Record<string, unknown>[] = [];
  if (nameFilter) {
    clauses.push({ headersSearchText: { $includes: `\n${nameFilter}:` } });
    if (valueFilter) {
      clauses.push({ headersSearchText: { $includes: valueFilter } });
    }
  } else if (valueFilter) {
    const colonIdx = valueFilter.indexOf(':');
    if (colonIdx > 0) {
      const shorthandName = valueFilter.slice(0, colonIdx).trim();
      const shorthandVal = valueFilter.slice(colonIdx + 1).trim();
      if (shorthandName) {
        clauses.push({
          $or: [
            { headersSearchText: { $includes: valueFilter } },
            {
              $and: [
                { headersSearchText: { $includes: `\n${shorthandName}:` } },
                ...(shorthandVal ? [{ headersSearchText: { $includes: shorthandVal } }] : []),
              ],
            },
          ],
        });
      } else {
        clauses.push({ headersSearchText: { $includes: valueFilter } });
      }
    } else {
      clauses.push({ headersSearchText: { $includes: valueFilter } });
    }
  }

  if (clauses.length === 0) return null;
  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

export function registerRequestLogsResource(app: Application): void {
  const handlers: Handlers = {
    async list(ctx, next) {
      const params = (ctx.action?.params ?? {}) as Record<string, unknown>;
      const page = parsePositiveInt(params.page, 1, 100000);
      const pageSize = parsePositiveInt(params.pageSize, 20, 200);
      const paginate = params.paginate !== false;
      const sort = Array.isArray(params.sort)
        ? (params.sort as string[])
        : typeof params.sort === 'string' && params.sort
          ? params.sort
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : ['-createdAt'];
      const appends = Array.isArray(params.appends)
        ? (params.appends as string[])
        : typeof params.appends === 'string' && params.appends
          ? params.appends
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

      const baseFilter =
        params.filter && typeof params.filter === 'object' && !Array.isArray(params.filter)
          ? (params.filter as Record<string, unknown>)
          : {};
      const headerName = typeof params.headerName === 'string' ? params.headerName : '';
      const headerValue = typeof params.headerValue === 'string' ? params.headerValue : '';
      const hasHeaderFilter = headerName.trim() !== '' || headerValue.trim() !== '';

      const repo = app.db.getRepository('apiRequestLogs');

      if (!hasHeaderFilter) {
        if (!paginate) {
          const rows = await repo.find({ filter: baseFilter, sort, appends });
          ctx.body = rows.map(sanitizeLogModel);
          await next();
          return;
        }
        const [rows, count] = await repo.findAndCount({
          filter: baseFilter,
          sort,
          page,
          pageSize,
          appends,
        });
        ctx.body = {
          count,
          rows: rows.map(sanitizeLogModel),
          page,
          pageSize,
          totalPage: Math.ceil(count / pageSize),
        };
        await next();
        return;
      }

      const headerPreFilter = buildHeaderSqlPreFilter(headerName, headerValue);
      const hasBaseKeys = Object.keys(baseFilter).length > 0;
      const combinedFilter =
        hasBaseKeys && headerPreFilter ? { $and: [baseFilter, headerPreFilter] } : headerPreFilter ?? baseFilter;

      const candidates = await repo.find({ filter: combinedFilter, sort, appends });
      const matched = candidates.filter((row) =>
        matchesHeaderFilter(
          {
            requestHeaders: row.get('requestHeaders'),
            responseHeaders: row.get('responseHeaders'),
          },
          headerName,
          headerValue,
        ),
      );

      if (!paginate) {
        ctx.body = matched.map(sanitizeLogModel);
        await next();
        return;
      }

      const count = matched.length;
      const start = (page - 1) * pageSize;
      const paged = matched.slice(start, start + pageSize);
      ctx.body = {
        count,
        rows: paged.map(sanitizeLogModel),
        page,
        pageSize,
        totalPage: Math.ceil(count / pageSize),
      };
      await next();
    },
  };

  app.resourceManager.define({
    name: 'apiRequestLogs',
    actions: handlers,
  });
}
