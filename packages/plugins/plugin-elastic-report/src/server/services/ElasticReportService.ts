/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import {
  DATA_VIEWS_COLLECTION,
  MAX_MCP_PREVIEW_SIZE,
  MAX_UI_PAGE_SIZE,
  REPORTS_COLLECTION,
} from '../../shared/constants';
import type {
  EsConnectionHealthResult,
  EsConnectionSummary,
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  FieldTopValuesResult,
  ID,
  ReportExecutionResult,
  ReportRuntimeOverrides,
  RoleSummary,
} from '../../shared/types';
import { getEffectiveRoles, normalizeRoleList } from '../acl-guard';
import type { ElasticsearchConnectionService } from './ElasticsearchConnectionService';
import {
  type ServerUserTokenContext,
  buildFieldCapabilityMap,
  compileKqlToQueryDsl,
  compileSearchRequest,
  normalizeReportSpec,
  parseSearchResponse,
  resolveAggregatableField,
} from './ReportQueryCompiler';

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
    allowedRoles: normalizeRoleList(plain.allowedRoles),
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
    allowedRoles: normalizeRoleList(plain.allowedRoles),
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
  allowedRoles?: string[];
  refreshFields?: boolean;
}

export interface SaveReportInput {
  id?: ID;
  title: string;
  description?: string | null;
  dataViewId: ID;
  spec: unknown;
  published?: boolean;
  allowedRoles?: string[];
}

export class ElasticReportService {
  constructor(
    private readonly app: Application,
    private readonly connections: ElasticsearchConnectionService,
  ) {}

  async listConnections(): Promise<EsConnectionSummary[]> {
    return this.connections.listConnections();
  }

  async testConnection(dataSourceKey: string, indexPattern = '*'): Promise<EsConnectionHealthResult> {
    const client = await this.connections.getClient(dataSourceKey);
    return client.testConnection(indexPattern);
  }

  async listAvailableRoles(): Promise<RoleSummary[]> {
    if (!this.app.db.hasCollection('roles')) {
      return [];
    }
    const rows = await this.app.db.getRepository('roles').find({
      sort: ['name'],
    });
    return rows
      .map((row) => {
        const plain = toPlainObject(row);
        const name = typeof plain.name === 'string' ? plain.name.trim() : '';
        const rawTitle = typeof plain.title === 'string' && plain.title.trim() ? plain.title.trim() : name;
        const title = rawTitle.replace(/^\{\{\s*t\(\s*['"](.+?)['"]\s*\)\s*\}\}$/, '$1');
        return { name, title };
      })
      .filter((r) => Boolean(r.name) && r.name !== 'anonymous');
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
      ...(input.allowedRoles !== undefined ? { allowedRoles: normalizeRoleList(input.allowedRoles) } : {}),
    };

    if (input.id !== undefined && input.id !== null && String(input.id).trim() !== '') {
      await repo.update({
        filterByTk: input.id,
        values,
      });
      return this.getDataView(input.id);
    }

    if (values.allowedRoles === undefined) {
      values.allowedRoles = [];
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

  async findReport(reportId: ID, transaction?: Transaction): Promise<EsReportRecord | null> {
    const repo = this.app.db.getRepository(REPORTS_COLLECTION);
    const row = await repo.findOne({
      filterByTk: reportId,
      appends: ['dataView'],
      transaction,
    });
    return row ? serializeReport(row) : null;
  }

  async getReport(reportId: ID): Promise<EsReportRecord> {
    const report = await this.findReport(reportId);
    if (!report) {
      throw new Error(`Report "${String(reportId)}" was not found`);
    }
    return report;
  }

  async saveReport(input: SaveReportInput, userId?: ID): Promise<EsReportRecord> {
    const title = input.title?.trim();
    if (!title) {
      throw new Error('Report title is required');
    }
    const dataView = await this.getDataView(input.dataViewId);
    const spec = normalizeReportSpec(input.spec);
    if (spec.queryMode !== 'simple' && spec.query && spec.query.trim()) {
      compileKqlToQueryDsl(spec.query);
    }
    const repo = this.app.db.getRepository(REPORTS_COLLECTION);

    const values: Record<string, unknown> = {
      title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      dataViewId: dataView.id,
      visualization: spec.visualization,
      spec,
      ...(input.published !== undefined ? { published: input.published } : {}),
      ...(input.allowedRoles !== undefined ? { allowedRoles: normalizeRoleList(input.allowedRoles) } : {}),
      ...(userId !== undefined ? { updatedById: userId } : {}),
    };

    if (input.id !== undefined && input.id !== null && String(input.id).trim() !== '') {
      await repo.update({
        filterByTk: input.id,
        values,
      });
      return this.getReport(input.id);
    }

    values.published ??= true;
    if (values.allowedRoles === undefined) {
      values.allowedRoles = [];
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
    userContext?: ServerUserTokenContext;
  }): Promise<{
    dataView: EsDataViewRecord;
    result: ReportExecutionResult;
  }> {
    const { dataView, fields } = await this.inspectDataViewFields(params.dataViewId, false);
    const normalizedSpec = normalizeReportSpec(params.spec);
    const client = await this.connections.getClient(dataView.dataSourceKey);

    let activePitId = params.overrides?.pitId;
    const needsDeepCursor =
      normalizedSpec.visualization === 'table' &&
      !activePitId &&
      ((params.overrides?.page ?? 1) * (params.overrides?.pageSize ?? normalizedSpec.pageSize ?? 20) > 10000 ||
        Boolean(params.overrides?.searchAfter));

    if (needsDeepCursor && !params.overrides?.searchAfter) {
      activePitId = (await client.openPit(dataView.indexPattern, '1m')) ?? undefined;
    }

    const { body, effectiveSpec } = compileSearchRequest({
      spec: normalizedSpec,
      overrides: params.overrides,
      timeField: dataView.timeField,
      fields,
      maxRowsCap: params.forMcp ? MAX_MCP_PREVIEW_SIZE : MAX_UI_PAGE_SIZE,
      userContext: params.userContext,
      usePit: Boolean(activePitId),
    });

    const rawSearch = await client.search(
      dataView.indexPattern,
      body,
      activePitId ? { pitId: activePitId } : undefined,
    );
    const result = parseSearchResponse(rawSearch, body, effectiveSpec, dataView.timeField);
    if (activePitId && !result.pitId) {
      result.pitId = activePitId;
    }
    return { dataView, result };
  }

  async runSavedReport(params: {
    reportId: ID;
    overrides?: ReportRuntimeOverrides;
    requirePublished?: boolean;
    forMcp?: boolean;
    userContext?: ServerUserTokenContext;
  }): Promise<{
    report: EsReportRecord;
    dataView: EsDataViewRecord;
    result: ReportExecutionResult;
  }> {
    const report = await this.getReport(params.reportId);
    if (params.requirePublished && !report.published) {
      throw new Error(`Report "${report.title}" is not published`);
    }

    const runtimeOverrides: ReportRuntimeOverrides | undefined =
      report.spec.allowInteractiveControls === false
        ? {
            contextFilters: params.overrides?.contextFilters,
            sharedFilters: params.overrides?.sharedFilters,
            timeZone: params.overrides?.timeZone,
            page: params.overrides?.page,
            pageSize: params.overrides?.pageSize,
            searchAfter: params.overrides?.searchAfter,
            pitId: params.overrides?.pitId,
          }
        : params.overrides;

    const { dataView, result } = await this.previewReport({
      dataViewId: report.dataViewId,
      spec: report.spec,
      overrides: runtimeOverrides,
      forMcp: params.forMcp,
      userContext: params.userContext,
    });

    return { report, dataView, result };
  }

  async inspectFieldTopValues(params: {
    dataViewId: ID;
    reportId?: ID;
    field: string;
    size?: number;
    overrides?: ReportRuntimeOverrides;
    userContext?: ServerUserTokenContext;
  }): Promise<FieldTopValuesResult> {
    const rawField = params.field.trim();
    if (!rawField) {
      throw new Error('field is required');
    }

    let baseSpec = normalizeReportSpec({ visualization: 'bar' });
    let targetDataViewId = params.dataViewId;
    if (params.reportId !== undefined && params.reportId !== null && String(params.reportId).trim() !== '') {
      const report = await this.getReport(params.reportId);
      targetDataViewId = report.dataViewId;
      baseSpec = report.spec;
    }

    const { dataView, fields } = await this.inspectDataViewFields(targetDataViewId, false);
    const fieldMap = buildFieldCapabilityMap(fields);
    const resolvedField = resolveAggregatableField(rawField, fieldMap);
    const topSize = Math.max(1, Math.min(25, Math.trunc(params.size ?? 10)));

    const probeSpec = normalizeReportSpec({
      ...baseSpec,
      visualization: 'bar',
      chart: {
        bucketType: 'terms',
        bucketField: resolvedField,
        topN: topSize,
        metricType: 'count',
      },
    });

    const { body, effectiveSpec } = compileSearchRequest({
      spec: probeSpec,
      overrides: params.overrides,
      timeField: dataView.timeField,
      fields,
      userContext: params.userContext,
    });

    const client = await this.connections.getClient(dataView.dataSourceKey);
    const rawSearch = await client.search(dataView.indexPattern, body);
    const parsed = parseSearchResponse(rawSearch, body, effectiveSpec, dataView.timeField);
    const totalDocs = parsed.total;

    return {
      field: rawField,
      resolvedField,
      totalDocs,
      buckets: parsed.series.map((pt) => ({
        value: pt.label,
        count: pt.count,
        percentage: totalDocs > 0 ? Number(((pt.count / totalDocs) * 100).toFixed(1)) : 0,
      })),
    };
  }
}

export function extractCurrentUserId(ctx?: Partial<Context>): ID | undefined {
  const stateUser = (ctx?.state as { currentUser?: { id?: ID } } | undefined)?.currentUser?.id;
  if (stateUser !== undefined && stateUser !== null) return stateUser;
  const authUser = (ctx?.auth as { user?: { id?: ID } } | undefined)?.user?.id;
  if (authUser !== undefined && authUser !== null) return authUser;
  return undefined;
}

export function extractServerUserContext(ctx?: Partial<Context>): ServerUserTokenContext {
  const stateUser = (
    ctx?.state as
      | {
          currentUser?: {
            id?: ID;
            username?: string;
            email?: string;
          };
        }
      | undefined
  )?.currentUser;
  const effectiveRole = getEffectiveRoles(ctx)[0];
  return {
    userId: extractCurrentUserId(ctx),
    ...(typeof stateUser?.username === 'string' ? { username: stateUser.username } : {}),
    ...(typeof stateUser?.email === 'string' ? { email: stateUser.email } : {}),
    ...(effectiveRole ? { role: effectiveRole } : {}),
  };
}
