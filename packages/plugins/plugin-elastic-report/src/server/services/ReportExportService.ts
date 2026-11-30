/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { once } from 'events';
import { PassThrough } from 'stream';
import { DEFAULT_MAX_EXPORT_ROWS, EXPORT_BATCH_SIZE } from '../../shared/constants';
import type { ExportFormat, ID, ReportRowHit, ReportRuntimeOverrides, ReportSpec } from '../../shared/types';
import type { ElasticsearchConnectionService } from './ElasticsearchConnectionService';
import type { ElasticReportService } from './ElasticReportService';
import {
  type ServerUserTokenContext,
  compileSearchRequest,
  normalizeReportSpec,
  parseSearchResponse,
} from './ReportQueryCompiler';

function readNestedField(source: Record<string, unknown>, path: string): unknown {
  if (path in source) return source[path];
  const segments = path.split('.');
  let cur: unknown = source;
  for (const seg of segments) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * Format and escape a CSV cell according to RFC-4180 while neutralizing
 * spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r` on non-numeric strings).
 */
export function escapeCsvCell(value: unknown, options?: { allowAtIdentifier?: boolean }): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  let str = typeof value === 'string' ? value : JSON.stringify(value);
  const isSafeAtFieldHeader = options?.allowAtIdentifier === true && /^@[A-Za-z0-9_.-]+$/.test(str);
  if (!isSafeAtFieldHeader && /^[=+\-@\t\r]/.test(str) && !/^-?\d+(\.\d+)?$/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatRowsAsCsv(rows: ReportRowHit[], columns: string[]): string {
  const lines: string[] = [];
  for (const row of rows) {
    const cells = columns.map((col) => {
      if (col === '_id') return escapeCsvCell(row._id);
      if (col === '_index') return escapeCsvCell(row._index);
      return escapeCsvCell(readNestedField(row.source, col));
    });
    lines.push(`${cells.join(',')}\r\n`);
  }
  return lines.join('');
}

function formatRowsAsNdjson(rows: ReportRowHit[]): string {
  return rows.map((row) => `${JSON.stringify({ _index: row._index, _id: row._id, ...row.source })}\n`).join('');
}

async function writeChunk(stream: PassThrough, chunk: string): Promise<void> {
  if (!chunk) return;
  if (!stream.write(chunk)) {
    await once(stream, 'drain');
  }
}

export class ReportExportService {
  constructor(
    private readonly connections: ElasticsearchConnectionService,
    private readonly reportService: ElasticReportService,
  ) {}

  private resolveMaxExportCap(requested?: number): number {
    const envCap = Number(process.env.ELASTIC_REPORT_MAX_EXPORT_ROWS);
    const hardCap = Number.isFinite(envCap) && envCap > 0 ? Math.trunc(envCap) : DEFAULT_MAX_EXPORT_ROWS;
    if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
      return Math.min(hardCap, Math.trunc(requested));
    }
    return hardCap;
  }

  async createExportStream(params: {
    reportId: ID;
    format: ExportFormat;
    overrides?: ReportRuntimeOverrides;
    columns?: string[];
    maxRows?: number;
    userContext?: ServerUserTokenContext;
  }): Promise<{
    stream: PassThrough;
    filename: string;
    contentType: string;
  }> {
    const report = await this.reportService.getReport(params.reportId);
    if (report.spec.allowExport === false) {
      const err = new Error('Data export is disabled for this report') as Error & { status?: number };
      err.status = 403;
      throw err;
    }

    const { dataView, fields } = await this.reportService.inspectDataViewFields(report.dataViewId, false);
    const client = await this.connections.getClient(dataView.dataSourceKey);

    const maxRows = this.resolveMaxExportCap(params.maxRows);
    const batchSize = Math.min(EXPORT_BATCH_SIZE, maxRows);

    const exportSpec: ReportSpec = normalizeReportSpec({
      ...report.spec,
      visualization: 'table',
      ...(params.columns && params.columns.length > 0 ? { columns: params.columns } : {}),
      chart: { ...report.spec.chart, showHistogram: false },
    });

    const effectiveOverrides: ReportRuntimeOverrides | undefined =
      report.spec.allowInteractiveControls === false
        ? {
            contextFilters: params.overrides?.contextFilters,
            sharedFilters: params.overrides?.sharedFilters,
            timeZone: params.overrides?.timeZone,
          }
        : params.overrides;

    const pitId = await client.openPit(dataView.indexPattern, '1m');

    // Preflight batch 1 BEFORE returning HTTP 200 stream headers so ACL/KQL/ES errors throw cleanly.
    const firstCompile = compileSearchRequest({
      spec: exportSpec,
      overrides: {
        ...effectiveOverrides,
        page: 1,
        pageSize: batchSize,
        searchAfter: undefined,
      },
      timeField: dataView.timeField,
      fields,
      maxRowsCap: EXPORT_BATCH_SIZE,
      userContext: params.userContext,
      usePit: Boolean(pitId),
    });
    firstCompile.body.size = batchSize;
    delete firstCompile.body.from;
    delete firstCompile.body.highlight;
    delete firstCompile.body.aggs;

    let firstParsed;
    try {
      const firstRaw = await client.search(dataView.indexPattern, firstCompile.body, pitId ? { pitId } : undefined);
      firstParsed = parseSearchResponse(firstRaw, firstCompile.body, firstCompile.effectiveSpec, dataView.timeField);
    } catch (error) {
      if (pitId) {
        await client.closePit(pitId);
      }
      throw error;
    }

    const resolvedColumns =
      params.columns && params.columns.length > 0
        ? params.columns
        : firstParsed.columns.length > 0
          ? firstParsed.columns
          : ['@timestamp', '_index', '_id'];

    const safeSlug =
      report.title
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || `report-${String(report.id)}`;
    const ext = params.format === 'ndjson' ? 'ndjson' : 'csv';
    const filename = `${safeSlug}.${ext}`;
    const contentType = params.format === 'ndjson' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8';

    const stream = new PassThrough();

    const pumpRemainingBatches = async () => {
      let exportedCount = 0;
      let activeCursor = firstParsed.nextSearchAfter;
      let activePit = firstParsed.pitId ?? pitId ?? undefined;

      try {
        if (params.format === 'csv') {
          await writeChunk(
            stream,
            `\uFEFF${resolvedColumns.map((col) => escapeCsvCell(col, { allowAtIdentifier: true })).join(',')}\r\n`,
          );
          await writeChunk(stream, formatRowsAsCsv(firstParsed.rows, resolvedColumns));
        } else {
          await writeChunk(stream, formatRowsAsNdjson(firstParsed.rows));
        }
        exportedCount += firstParsed.rows.length;

        while (
          exportedCount < maxRows &&
          firstParsed.rows.length === batchSize &&
          activeCursor &&
          activeCursor.length > 0
        ) {
          const remaining = maxRows - exportedCount;
          const nextSize = Math.min(EXPORT_BATCH_SIZE, remaining);

          const nextCompile = compileSearchRequest({
            spec: exportSpec,
            overrides: {
              ...effectiveOverrides,
              pageSize: nextSize,
              searchAfter: activeCursor,
            },
            timeField: dataView.timeField,
            fields,
            maxRowsCap: EXPORT_BATCH_SIZE,
            userContext: params.userContext,
            usePit: Boolean(activePit),
          });
          nextCompile.body.size = nextSize;
          nextCompile.body.search_after = activeCursor;
          delete nextCompile.body.from;
          delete nextCompile.body.highlight;
          delete nextCompile.body.aggs;

          const nextRaw = await client.search(
            dataView.indexPattern,
            nextCompile.body,
            activePit ? { pitId: activePit } : undefined,
          );
          const nextParsed = parseSearchResponse(
            nextRaw,
            nextCompile.body,
            nextCompile.effectiveSpec,
            dataView.timeField,
          );
          if (nextParsed.pitId) {
            activePit = nextParsed.pitId;
          }
          if (nextParsed.rows.length === 0) {
            break;
          }

          if (params.format === 'csv') {
            await writeChunk(stream, formatRowsAsCsv(nextParsed.rows, resolvedColumns));
          } else {
            await writeChunk(stream, formatRowsAsNdjson(nextParsed.rows));
          }

          exportedCount += nextParsed.rows.length;
          activeCursor = nextParsed.nextSearchAfter;
          if (nextParsed.rows.length < nextSize) {
            break;
          }
        }

        stream.end();
      } catch (err) {
        stream.destroy(err instanceof Error ? err : new Error(String(err)));
      } finally {
        if (activePit) {
          await client.closePit(activePit);
        }
      }
    };

    pumpRemainingBatches();

    return {
      stream,
      filename,
      contentType,
    };
  }
}
