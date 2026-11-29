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
import {
  DATA_VIEWS_COLLECTION,
  MAX_MCP_PREVIEW_SIZE,
  MAX_UI_PAGE_SIZE,
  REPORTS_COLLECTION,
} from '../../shared/constants';
import type {
  EsConnectionSummary,
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  ID,
  ReportExecutionResult,
  ReportRuntimeOverrides,
  ReportSpec,
} from '../../shared/types';
import type { ElasticsearchConnectionService } from './ElasticsearchConnectionService';
import { compileSearchRequest, normalizeReportSpec, parseSearchResponse } from './ReportQueryCompiler';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlainObject(modelOrRow: unknown): Record<string, unknown> {
  if (isRecord(modelOrRow) && typeof modelOrRow.toJSON === 'function') {
    const json = modelOrRow.toJSON();
    return isRecord(json) ? json : {};
  }
  return isRecord(modelOrRow) ? modelOrRow : {};
}

function serializeDataView(row: unknown): EsDataViewRecord {
  const plain = toPlainObject(row);
  return {
    id: (plain.id as ID) ?? '',
    title: typeof plain.title === 'string' ? plain.title : '',
    dataSourceKey: typeof plain.dataSourceKey === 'string' ? plain.dataSourceKey : '',
    indexPattern: typeof plain.indexPattern === 'string' ? plain.indexPattern : '',
    timeField: typeof plain.timeField === 'string' && plain.timeField.trim() ? plain.timeField.trim() : null,
    description: typeof plain.description === 'string' ? plain.description : null,
    cachedFields: Array.isArray(plain.cachedFields) ? (plain.cachedFields as EsFieldCapability[]) : null,
    ...(typeof plain.createdAt === 'string' ? { createdAt: plain.createdAt } : {}),
    ...(typeof plain.updatedAt === 'string' ? { updatedAt: plain.updatedAt } : {}),
  };
}

function serializeReport(row: unknown): EsReportRecord {
  const plain = toPlainObject(row);
  const spec = normalizeReportSpec(plain.spec, plain.visualization);
  return {
    id: (plain.id as ID) ?? '',
    title: typeof plain.title === 'string' ? plain.title : '',
    description: typeof plain.description === 'string' ? plain.description : null,
    dataViewId: (plain.dataViewId as ID) ?? '',
    dataView: isRecord(plain.dataView) ? serializeDataView(plain.dataView) : null,
    visualization: spec.visualization,
    spec,
    published: plain.published !== false,
    ...(typeof plain.createdAt === 'string' ? { createdAt: plain.createdAt } : {}),
    ...(typeof plain.updatedAt === 'string' ? { updatedAt: plain.updatedAt } : {}),
  };
}

export interface UpsertDataViewInput {
  id?: ID;
  title: string;
  dataSourceKey: string;
  indexPattern: string;
  timeField?: string | null;
  description?: string | null;
  refreshFields?: boolean;
}

export interface SaveReportInput {
  id?: ID;
  title: string;
  description?: string | null;
  dataViewId: ID;
  spec: unknown;
  published?: boolean;
}

export class ElasticReportService {
  constructor(
    private readonly app: Application,
    private readonly connections: ElasticsearchConnectionService,
  ) {}

  async listConnections(): Promise<EsConnectionSummary[]> {
    return this.connections.listConnections();
  }

  async listIndices(dataSourceKey: string, indexPattern = '*'): Promise<string[]> {
    const client = await this.connections.getClient(dataSourceKey);
    return client.readIndices(indexPattern);
  }

  async listDataViews(): Promise<EsDataViewRecord[]> {
    const repo = this.app.db.getRepository(DATA_VIEWS_COLLECTION);
    const rows = await repo.find({ sort: ['-id'] });
    return rows.map(serializeDataView);
  }

  async getDataView(dataViewId: ID): Promise<EsDataViewRecord> {
    const repo = this.app.db.getRepository(DATA_VIEWS_COLLECTION);
    const row = await repo.findOne({ filterByTk: dataViewId });
    if (!row) {
      throw new Error(`Data view "${String(dataViewId)}" was not found`);
    }
    return serializeDataView(row);
  }

  async inspectFieldsBySource(dataSourceKey: string, indexPattern: string): Promise<EsFieldCapability[]> {
    const client = await this.connections.getClient(dataSourceKey);
    return client.inspectFields(indexPattern);
  }

  async inspectDataViewFields(
    dataViewId: ID,
    refresh = false,
  ): Promise<{
    dataView: EsDataViewRecord;
    fields: EsFieldCapability[];
  }> {
    const dataView = await this.getDataView(dataViewId);
    if (!refresh && Array.isArray(dataView.cachedFields) && dataView.cachedFields.length > 0) {
      return { dataView, fields: dataView.cachedFields };
    }

    const fields = await this.inspectFieldsBySource(dataView.dataSourceKey, dataView.indexPattern);
    const repo = this.app.db.getRepository(DATA_VIEWS_COLLECTION);
    await repo.update({
      filterByTk: dataView.id,
      values: { cachedFields: fields },
    });

    return {
      dataView: { ...dataView, cachedFields: fields },
      fields,
    };
  }

  async upsertDataView(input: UpsertDataViewInput, userId?: ID): Promise<EsDataViewRecord> {
    const title = input.title?.trim();
    const dataSourceKey = input.dataSourceKey?.trim();
    const indexPattern = input.indexPattern?.trim();
    if (!title) throw new Error('Data view title is required');
    if (!dataSourceKey) throw new Error('Elasticsearch dataSourceKey is required');
    if (!indexPattern) throw new Error('Index pattern is required');

    const fields = await this.inspectFieldsBySource(dataSourceKey, indexPattern);
    let timeField = input.timeField?.trim() || null;
    if (!timeField) {
      const autoDate =
        fields.find((f) => f.name === '@timestamp' && (f.type === 'date' || f.type === 'date_nanos')) ??
        fields.find((f) => f.type === 'date' || f.type === 'date_nanos');
      timeField = autoDate?.name ?? null;
    }

    const repo = this.app.db.getRepository(DATA_VIEWS_COLLECTION);
    const values: Record<string, unknown> = {
      title,
      dataSourceKey,
      indexPattern,
      timeField,
      description: input.description ?? null,
      cachedFields: fields,
    };

    if (input.id !== undefined && input.id !== null && String(input.id).trim() !== '') {
      await repo.update({
        filterByTk: input.id,
        values,
      });
      return this.getDataView(input.id);
    }

    if (userId !== undefined) {
      values.createdById = userId;
    }
    const created = await repo.create({ values });
    return serializeDataView(created);
  }

  async listReports(options?: { publishedOnly?: boolean; search?: string }): Promise<EsReportRecord[]> {
    const repo = this.app.db.getRepository(REPORTS_COLLECTION);
    const filter: Record<string, unknown> = {};
    if (options?.publishedOnly) {
      filter.published = true;
    }
    if (options?.search?.trim()) {
      filter.title = { $includes: options.search.trim() };
    }
    const rows = await repo.find({
      filter,
      appends: ['dataView'],
      sort: ['-updatedAt', '-id'],
    });
    return rows.map(serializeReport);
  }

  async getReport(reportId: ID): Promise<EsReportRecord> {
    const repo = this.app.db.getRepository(REPORTS_COLLECTION);
    const row = await repo.findOne({
      filterByTk: reportId,
      appends: ['dataView'],
    });
    if (!row) {
      throw new Error(`Report "${String(reportId)}" was not found`);
    }
    return serializeReport(row);
  }

  async saveReport(input: SaveReportInput, userId?: ID): Promise<EsReportRecord> {
    const title = input.title?.trim();
    if (!title) {
      throw new Error('Report title is required');
    }
    const dataView = await this.getDataView(input.dataViewId);
    const spec = normalizeReportSpec(input.spec);
    const repo = this.app.db.getRepository(REPORTS_COLLECTION);

    const values: Record<string, unknown> = {
      title,
      description: input.description ?? null,
      dataViewId: dataView.id,
      visualization: spec.visualization,
      spec,
      published: input.published !== false,
      ...(userId !== undefined ? { updatedById: userId } : {}),
    };

    if (input.id !== undefined && input.id !== null && String(input.id).trim() !== '') {
      await repo.update({
        filterByTk: input.id,
        values,
      });
      return this.getReport(input.id);
    }

    if (userId !== undefined) {
      values.createdById = userId;
    }
    const created = await repo.create({ values });
    const plain = toPlainObject(created);
    return this.getReport(plain.id as ID);
  }

  async previewReport(params: {
    dataViewId: ID;
    spec: unknown;
    overrides?: ReportRuntimeOverrides;
    forMcp?: boolean;
  }): Promise<{
    dataView: EsDataViewRecord;
    result: ReportExecutionResult;
  }> {
    const { dataView, fields } = await this.inspectDataViewFields(params.dataViewId, false);
    const normalizedSpec = normalizeReportSpec(params.spec);
    const { body, effectiveSpec } = compileSearchRequest({
      spec: normalizedSpec,
      overrides: params.overrides,
      timeField: dataView.timeField,
      fields,
      maxRowsCap: params.forMcp ? MAX_MCP_PREVIEW_SIZE : MAX_UI_PAGE_SIZE,
    });

    const client = await this.connections.getClient(dataView.dataSourceKey);
    const rawSearch = await client.search(dataView.indexPattern, body);
    const result = parseSearchResponse(rawSearch, body, effectiveSpec, dataView.timeField);
    return { dataView, result };
  }

  async runSavedReport(params: {
    reportId: ID;
    overrides?: ReportRuntimeOverrides;
    requirePublished?: boolean;
    forMcp?: boolean;
  }): Promise<{
    report: EsReportRecord;
    dataView: EsDataViewRecord;
    result: ReportExecutionResult;
  }> {
    const report = await this.getReport(params.reportId);
    if (params.requirePublished && !report.published) {
      throw new Error(`Report "${report.title}" is not published`);
    }

    const runtimeOverrides =
      report.spec.allowInteractiveControls === false
        ? {
            page: params.overrides?.page,
            pageSize: params.overrides?.pageSize,
            searchAfter: params.overrides?.searchAfter,
          }
        : params.overrides;

    const { dataView, result } = await this.previewReport({
      dataViewId: report.dataViewId,
      spec: report.spec,
      overrides: runtimeOverrides,
      forMcp: params.forMcp,
    });

    return { report, dataView, result };
  }
}

export function extractCurrentUserId(ctx?: Partial<Context>): ID | undefined {
  const stateUser = (ctx?.state as { currentUser?: { id?: ID } } | undefined)?.currentUser?.id;
  if (stateUser !== undefined && stateUser !== null) return stateUser;
  const authUser = (ctx?.auth as { user?: { id?: ID } } | undefined)?.user?.id;
  if (authUser !== undefined && authUser !== null) return authUser;
  return undefined;
}
