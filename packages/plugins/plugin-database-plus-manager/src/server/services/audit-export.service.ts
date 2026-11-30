// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { ALL_DATASOURCES_KEY, DPM_LOG_COLLECTIONS } from '../constants/logs';

export interface AuditFilterOptions {
  dataSource?: string;
  collectionName?: string;
  actionName?: string;
  username?: string;
  reqId?: string;
  statusCategory?: 'all' | 'success' | 'error';
  startDate?: string;
  endDate?: string;
  page?: number;
  pageSize?: number;
}

interface RowLike {
  toJSON?: () => Record<string, unknown>;
  get?: (field?: string) => unknown;
  [key: string]: unknown;
}

function toPlainRow(row: RowLike): Record<string, unknown> {
  if (typeof row.toJSON === 'function') {
    return row.toJSON();
  }
  if (typeof row.get === 'function') {
    const val = row.get();
    if (val && typeof val === 'object') {
      return val as Record<string, unknown>;
    }
  }
  return { ...row };
}

// Escape CSV cells and neutralize spreadsheet formula prefixes (=, +, -, @)
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const neutralized = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export class AuditExportService {
  private app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  buildFilter(options: AuditFilterOptions): Record<string, unknown> {
    const clauses: Array<Record<string, unknown>> = [];

    if (options.dataSource && options.dataSource !== ALL_DATASOURCES_KEY) {
      clauses.push({ dataSourceKey: options.dataSource });
    }
    if (options.collectionName?.trim()) {
      clauses.push({ collectionName: { $includes: options.collectionName.trim() } });
    }
    if (options.actionName?.trim()) {
      clauses.push({ actionName: options.actionName.trim() });
    }
    if (options.username?.trim()) {
      clauses.push({ userUsername: { $includes: options.username.trim() } });
    }
    if (options.reqId?.trim()) {
      clauses.push({ reqId: options.reqId.trim() });
    }
    if (options.statusCategory === 'error') {
      clauses.push({ statusCode: { $gte: 400 } });
    } else if (options.statusCategory === 'success') {
      clauses.push({ statusCode: { $lt: 400 } });
    }
    if (options.startDate) {
      const d = new Date(options.startDate);
      if (!Number.isNaN(d.getTime())) {
        clauses.push({ createdAt: { $gte: d } });
      }
    }
    if (options.endDate) {
      const d = new Date(options.endDate);
      if (!Number.isNaN(d.getTime())) {
        clauses.push({ createdAt: { $lte: d } });
      }
    }

    if (clauses.length === 0) return {};
    if (clauses.length === 1) return clauses[0];
    return { $and: clauses };
  }

  async listAuditLogs(options: AuditFilterOptions): Promise<{
    rows: Array<Record<string, unknown>>;
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = Math.max(1, Math.trunc(Number(options.page) || 1));
    const pageSize = Math.min(200, Math.max(1, Math.trunc(Number(options.pageSize) || 20)));
    const filter = this.buildFilter(options);

    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
      | {
          findAndCount?: (opts: Record<string, unknown>) => Promise<[RowLike[], number]>;
        }
      | undefined;

    if (!repo?.findAndCount) {
      return { rows: [], total: 0, page, pageSize };
    }

    const [rows, total] = await repo.findAndCount({
      filter,
      sort: ['-createdAt', '-id'],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return {
      rows: rows.map(toPlainRow),
      total: Number(total || 0),
      page,
      pageSize,
    };
  }

  async exportAuditLogs(
    options: AuditFilterOptions & { format?: 'csv' | 'json'; limit?: number },
  ): Promise<{ filename: string; contentType: string; content: string }> {
    const maxRows = Math.min(10_000, Math.max(1, Math.trunc(Number(options.limit) || 2000)));
    const filter = this.buildFilter(options);

    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
      | { find?: (opts: Record<string, unknown>) => Promise<RowLike[]> }
      | undefined;

    const rawRows = repo?.find
      ? await repo.find({
          filter,
          sort: ['-createdAt', '-id'],
          limit: maxRows,
        })
      : [];
    const rows = rawRows.map(toPlainRow);
    const dsLabel = options.dataSource && options.dataSource !== ALL_DATASOURCES_KEY ? options.dataSource : 'all';

    if (options.format === 'json') {
      return {
        filename: `audit_logs_${dsLabel}_${Date.now()}.json`,
        contentType: 'application/json; charset=utf-8',
        content: JSON.stringify(rows, null, 2),
      };
    }

    const columns = [
      'id',
      'createdAt',
      'reqId',
      'dataSourceKey',
      'userUsername',
      'ip',
      'method',
      'path',
      'collectionName',
      'actionName',
      'recordId',
      'statusCode',
      'durationMs',
      'diff',
      'errorMessage',
    ];
    const lines = [columns.join(',')];
    for (const row of rows) {
      lines.push(columns.map((col) => escapeCsvCell(row[col])).join(','));
    }

    return {
      filename: `audit_logs_${dsLabel}_${Date.now()}.csv`,
      contentType: 'text/csv; charset=utf-8',
      // Include UTF-8 BOM so Excel renders Vietnamese and Chinese characters properly
      content: `\uFEFF${lines.join('\n')}`,
    };
  }
}
