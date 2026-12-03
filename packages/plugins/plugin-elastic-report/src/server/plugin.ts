/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { resolve } from 'path';
import type { Context, Next } from '@nocobase/actions';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { Plugin, type InstallOptions } from '@nocobase/server';
import {
  ACL_SNIPPET,
  DATA_VIEWS_COLLECTION,
  MCP_RELATIVE_PATH,
  MCP_RESOURCE_NAME,
  MCP_SERVER_NAME,
  REPORTS_COLLECTION,
  SERVICE_RESOURCE,
  WORKFLOW_INSTRUCTION_TYPE,
} from '../shared/constants';
import type { ExportFormat, ID, ReportRuntimeOverrides } from '../shared/types';
import {
  assertCanAccessDataView,
  assertCanAccessReport,
  assertCanManageReports,
  canAccessReport,
  normalizeRoleList,
} from './acl-guard';
import { ElasticReportMcpServer } from './mcp/ElasticReportMcpServer';
import { createReportBlockTools } from './report-block-tools';
import { createElasticReportToolCatalog, type ElasticReportToolDefinition } from './mcp/ElasticReportToolCatalog';
import { ElasticsearchConnectionService } from './services/ElasticsearchConnectionService';
import { ElasticReportService, extractCurrentUserId, extractServerUserContext } from './services/ElasticReportService';
import { ReportExportService } from './services/ReportExportService';
import { ElasticReportQueryInstruction } from './workflow/ElasticReportQueryInstruction';

interface AIToolsManagerLike {
  registerTools: (
    tools: Array<{
      scope: 'CUSTOM' | 'GENERAL' | 'SPECIFIED';
      defaultPermission: 'ALLOW' | 'ASK';
      execution: 'backend' | 'frontend';
      introduction: { title: string; about: string };
      definition: { name: string; description: string; schema: Record<string, unknown> };
      invoke: (ctx: Context, args: Record<string, unknown>) => Promise<unknown>;
    }>,
  ) => void;
}

interface AIMcpManagerLike {
  registerMCP: (registration: Record<string, unknown>) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getActionPayload(ctx: Context): Record<string, unknown> {
  const query = isRecord(ctx.request?.query) ? ctx.request.query : {};
  const actionParams = isRecord(ctx.action?.params) ? ctx.action.params : {};
  const body = isRecord(ctx.request?.body) ? ctx.request.body : {};
  const paramValues = isRecord(actionParams.values) ? actionParams.values : {};
  return {
    ...query,
    ...actionParams,
    ...body,
    ...paramValues,
  };
}

function parseIdParam(value: unknown, label: string): ID {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  const err = new Error(`${label} is required`) as Error & { status?: number };
  err.status = 400;
  throw err;
}

function parseOverridesParam(raw: unknown): ReportRuntimeOverrides | undefined {
  if (isRecord(raw)) {
    return raw as ReportRuntimeOverrides;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? (parsed as ReportRuntimeOverrides) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class PluginElasticReportServer extends Plugin {
  public connectionService!: ElasticsearchConnectionService;
  public reportService!: ElasticReportService;
  public exportService!: ReportExportService;
  public mcpServer!: ElasticReportMcpServer;
  private toolsCatalog: ElasticReportToolDefinition[] = [];
  private readonly schemaCollections = [DATA_VIEWS_COLLECTION, REPORTS_COLLECTION];

  async beforeLoad() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
    this.connectionService = new ElasticsearchConnectionService(this.app);
    this.reportService = new ElasticReportService(this.app, this.connectionService);
    this.exportService = new ReportExportService(this.connectionService, this.reportService);
    this.toolsCatalog = createElasticReportToolCatalog(this.app, this.reportService);
    this.mcpServer = new ElasticReportMcpServer({
      version: this.options?.version || '0.8.0',
      tools: this.toolsCatalog,
      logger: this.app.logger,
    });
  }

  async load() {
    this.registerServiceResource();
    this.registerMcpEndpoint();
    this.registerAclRules();
    this.registerWorkflowInstructions();
    this.registerAITools();
    await this.registerPluginMcpClientEntry();

    this.app.on('beforeStop', async () => {
      await this.connectionService?.close();
    });
  }

  private registerWorkflowInstructions() {
    const workflow = this.app.pm.get('workflow') as WorkflowPlugin | undefined;
    if (!workflow || typeof workflow.registerInstruction !== 'function') {
      return;
    }
    workflow.registerInstruction(
      WORKFLOW_INSTRUCTION_TYPE,
      new ElasticReportQueryInstruction(workflow, this.reportService),
    );
  }

  async install(_options?: InstallOptions) {
    await this.ensureSchema();
  }

  async upgrade() {
    await this.ensureSchema();
  }

  private getApiBasePath(): string {
    const rawPrefix = this.app.resourcer?.options?.prefix ?? process.env.API_BASE_PATH ?? '/api';
    const cleaned = rawPrefix.replace(/\/+/g, '/').replace(/\/$/, '');
    return cleaned;
  }

  private getMcpEndpointPath(): string {
    return `${this.getApiBasePath()}${MCP_RELATIVE_PATH}`;
  }

  private resolveInternalMcpUrl(): string {
    const port = process.env.APP_PORT || '13000';
    const host = process.env.ELASTIC_REPORT_MCP_INTERNAL_HOST || `http://127.0.0.1:${port}`;
    return `${host.replace(/\/$/, '')}${this.getMcpEndpointPath()}`;
  }

  private registerServiceResource() {
    this.app.resourceManager.define({
      name: SERVICE_RESOURCE,
      actions: {
        listConnections: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          ctx.body = await this.reportService.listConnections();
          await next();
        },

        testConnection: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          const payload = getActionPayload(ctx);
          const dataSourceKey = typeof payload.dataSourceKey === 'string' ? payload.dataSourceKey.trim() : '';
          if (!dataSourceKey) {
            ctx.throw(400, 'dataSourceKey is required');
          }
          const indexPattern =
            typeof payload.indexPattern === 'string' && payload.indexPattern.trim() ? payload.indexPattern.trim() : '*';
          try {
            ctx.body = await this.reportService.testConnection(dataSourceKey, indexPattern);
          } catch (error) {
            ctx.throw(400, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        listRoles: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          ctx.body = await this.reportService.listAvailableRoles();
          await next();
        },

        listIndices: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          const payload = getActionPayload(ctx);
          const dataSourceKey = typeof payload.dataSourceKey === 'string' ? payload.dataSourceKey.trim() : '';
          if (!dataSourceKey) {
            ctx.throw(400, 'dataSourceKey is required');
          }
          const indexPattern =
            typeof payload.indexPattern === 'string' && payload.indexPattern.trim() ? payload.indexPattern.trim() : '*';
          try {
            ctx.body = await this.reportService.listIndices(dataSourceKey, indexPattern);
          } catch (error) {
            ctx.throw(400, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        inspectFields: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          try {
            if (payload.dataViewId !== undefined && payload.dataViewId !== null && String(payload.dataViewId).trim()) {
              const dvId = parseIdParam(payload.dataViewId, 'dataViewId');
              const refresh = payload.refresh === true || payload.refresh === 'true';
              if (refresh) {
                assertCanManageReports(this.app, ctx);
              } else {
                const dv = await this.reportService.getDataView(dvId);
                assertCanAccessDataView(this.app, ctx, dv);
              }
              ctx.body = await this.reportService.inspectDataViewFields(dvId, refresh);
            } else {
              assertCanManageReports(this.app, ctx);
              const dataSourceKey = typeof payload.dataSourceKey === 'string' ? payload.dataSourceKey.trim() : '';
              const indexPattern = typeof payload.indexPattern === 'string' ? payload.indexPattern.trim() : '';
              if (!dataSourceKey || !indexPattern) {
                ctx.throw(400, 'Either dataViewId or (dataSourceKey + indexPattern) is required');
              }
              const fields = await this.reportService.inspectFieldsBySource(dataSourceKey, indexPattern);
              ctx.body = { fields };
            }
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        upsertDataView: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          const payload = getActionPayload(ctx);
          try {
            ctx.body = await this.reportService.upsertDataView(
              {
                ...(payload.id !== undefined && payload.id !== null && String(payload.id).trim() !== ''
                  ? { id: parseIdParam(payload.id, 'id') }
                  : {}),
                title: typeof payload.title === 'string' ? payload.title : '',
                dataSourceKey: typeof payload.dataSourceKey === 'string' ? payload.dataSourceKey : '',
                indexPattern: typeof payload.indexPattern === 'string' ? payload.indexPattern : '',
                timeField: typeof payload.timeField === 'string' ? payload.timeField : null,
                description: typeof payload.description === 'string' ? payload.description : null,
                ...(payload.allowedRoles !== undefined
                  ? { allowedRoles: normalizeRoleList(payload.allowedRoles) }
                  : {}),
              },
              extractCurrentUserId(ctx),
            );
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        previewReport: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          const payload = getActionPayload(ctx);
          try {
            const dataViewId = parseIdParam(payload.dataViewId, 'dataViewId');
            ctx.body = await this.reportService.previewReport({
              dataViewId,
              spec: payload.spec,
              overrides: parseOverridesParam(payload.overrides),
              userContext: extractServerUserContext(ctx),
            });
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        saveReport: async (ctx: Context, next: Next) => {
          assertCanManageReports(this.app, ctx);
          const payload = getActionPayload(ctx);
          try {
            ctx.body = await this.reportService.saveReport(
              {
                ...(payload.id !== undefined && payload.id !== null && String(payload.id).trim() !== ''
                  ? { id: parseIdParam(payload.id, 'id') }
                  : {}),
                title: typeof payload.title === 'string' ? payload.title : '',
                description: typeof payload.description === 'string' ? payload.description : null,
                dataViewId: parseIdParam(payload.dataViewId, 'dataViewId'),
                spec: payload.spec,
                published: payload.published !== false,
                ...(payload.allowedRoles !== undefined
                  ? { allowedRoles: normalizeRoleList(payload.allowedRoles) }
                  : {}),
              },
              extractCurrentUserId(ctx),
            );
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        listPublishedReports: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          const search = typeof payload.search === 'string' ? payload.search : undefined;
          const publishedReports = await this.reportService.listReports({
            publishedOnly: true,
            search,
          });
          ctx.body = publishedReports.filter((report) => canAccessReport(this.app, ctx, report, report.dataView));
          await next();
        },

        getReportMeta: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          const rawId = payload.reportId ?? ctx.action?.params?.filterByTk;
          try {
            const reportId = parseIdParam(rawId, 'reportId');
            const report = await this.reportService.getReport(reportId);
            const { dataView, fields } = await this.reportService.inspectDataViewFields(report.dataViewId, false);
            assertCanAccessReport(this.app, ctx, report, dataView);
            ctx.body = { report, dataView, fields };
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        runReport: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          const rawId = payload.reportId ?? ctx.action?.params?.filterByTk;
          try {
            const reportId = parseIdParam(rawId, 'reportId');
            const report = await this.reportService.getReport(reportId);
            const dataView = report.dataView ?? (await this.reportService.getDataView(report.dataViewId));
            assertCanAccessReport(this.app, ctx, report, dataView);
            ctx.body = await this.reportService.runSavedReport({
              reportId,
              overrides: parseOverridesParam(payload.overrides),
              requirePublished: false,
              userContext: extractServerUserContext(ctx),
            });
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        inspectTopValues: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          try {
            const field = typeof payload.field === 'string' ? payload.field.trim() : '';
            if (!field) {
              ctx.throw(400, 'field is required');
            }
            let dataViewId: ID;
            let reportId: ID | undefined;
            if (payload.reportId !== undefined && payload.reportId !== null && String(payload.reportId).trim() !== '') {
              reportId = parseIdParam(payload.reportId, 'reportId');
              const report = await this.reportService.getReport(reportId);
              const dataView = report.dataView ?? (await this.reportService.getDataView(report.dataViewId));
              assertCanAccessReport(this.app, ctx, report, dataView);
              dataViewId = report.dataViewId;
            } else {
              dataViewId = parseIdParam(payload.dataViewId, 'dataViewId');
              const dataView = await this.reportService.getDataView(dataViewId);
              assertCanAccessDataView(this.app, ctx, dataView);
            }

            ctx.body = await this.reportService.inspectFieldTopValues({
              dataViewId,
              ...(reportId !== undefined ? { reportId } : {}),
              field,
              size: typeof payload.size === 'number' ? payload.size : Number(payload.size) || 10,
              overrides: parseOverridesParam(payload.overrides),
              userContext: extractServerUserContext(ctx),
            });
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        exportReport: async (ctx: Context, next: Next) => {
          const payload = getActionPayload(ctx);
          const rawId = payload.reportId ?? ctx.action?.params?.filterByTk;
          try {
            const reportId = parseIdParam(rawId, 'reportId');
            const report = await this.reportService.getReport(reportId);
            const dataView = report.dataView ?? (await this.reportService.getDataView(report.dataViewId));
            assertCanAccessReport(this.app, ctx, report, dataView);

            const format: ExportFormat = payload.format === 'ndjson' ? 'ndjson' : 'csv';
            const columns = Array.isArray(payload.columns)
              ? payload.columns.filter((c): c is string => typeof c === 'string' && Boolean(c.trim()))
              : typeof payload.columns === 'string' && payload.columns.trim()
                ? payload.columns
                    .split(',')
                    .map((c) => c.trim())
                    .filter(Boolean)
                : undefined;
            const maxRows =
              typeof payload.maxRows === 'number'
                ? payload.maxRows
                : payload.maxRows !== undefined
                  ? Number(payload.maxRows)
                  : undefined;

            const { stream, filename, contentType } = await this.exportService.createExportStream({
              reportId,
              format,
              overrides: parseOverridesParam(payload.overrides),
              ...(columns ? { columns } : {}),
              ...(maxRows !== undefined && Number.isFinite(maxRows) ? { maxRows } : {}),
              userContext: extractServerUserContext(ctx),
            });

            ctx.withoutDataWrapping = true;
            ctx.status = 200;
            ctx.type = contentType;
            ctx.set('Content-Disposition', `attachment; filename="${filename}"`);
            ctx.body = stream;
          } catch (error) {
            const status = (error as { status?: number } | undefined)?.status ?? 400;
            ctx.throw(status, error instanceof Error ? error.message : String(error));
          }
          await next();
        },

        getMcpInfo: async (ctx: Context, next: Next) => {
          ctx.body = {
            serverName: MCP_SERVER_NAME,
            endpointPath: this.getMcpEndpointPath(),
            internalUrl: this.resolveInternalMcpUrl(),
            useUserContext: true,
            tools: this.mcpServer.getToolsMetadata(),
          };
          await next();
        },
      },
    });
  }

  private registerMcpEndpoint() {
    const mcpActionHandler = async (ctx: Context) => {
      await this.mcpServer.handleRequest(ctx);
    };

    this.app.resourceManager.define({
      name: MCP_RESOURCE_NAME,
      actions: {
        list: mcpActionHandler,
        create: mcpActionHandler,
      },
      only: ['list', 'create'],
    });
  }

  private registerAclRules() {
    // Viewers on pages can list published reports, inspect report metadata/top-values, run, and export published reports.
    this.app.acl.allow(
      SERVICE_RESOURCE,
      ['listPublishedReports', 'getReportMeta', 'runReport', 'inspectTopValues', 'exportReport'],
      'loggedIn',
    );
    // Dedicated MCP endpoint requires authentication; tool-level ACL enforces read vs manage permissions.
    this.app.acl.allow(MCP_RESOURCE_NAME, '*', 'loggedIn');

    // Full studio & data-view management is grouped under the plugin settings snippet.
    this.app.acl.registerSnippet({
      name: ACL_SNIPPET,
      actions: [
        `${DATA_VIEWS_COLLECTION}:list`,
        `${DATA_VIEWS_COLLECTION}:get`,
        `${DATA_VIEWS_COLLECTION}:create`,
        `${DATA_VIEWS_COLLECTION}:update`,
        `${DATA_VIEWS_COLLECTION}:destroy`,
        `${REPORTS_COLLECTION}:list`,
        `${REPORTS_COLLECTION}:get`,
        `${REPORTS_COLLECTION}:create`,
        `${REPORTS_COLLECTION}:update`,
        `${REPORTS_COLLECTION}:destroy`,
        `${SERVICE_RESOURCE}:*`,
      ],
    });
  }

  private registerAITools() {
    const toolsManager = (this.app as unknown as { aiManager?: { toolsManager?: AIToolsManagerLike } }).aiManager
      ?.toolsManager;
    if (!toolsManager) {
      this.app.logger?.info?.(
        '[plugin-elastic-report] aiManager.toolsManager is not present; skipping direct AI tool registration',
      );
      return;
    }

    toolsManager.registerTools(
      [...this.toolsCatalog, ...createReportBlockTools(this.app, this.reportService)].map((tool) => ({
        scope: 'CUSTOM',
        defaultPermission: tool.defaultPermission,
        execution: 'backend',
        introduction: {
          title: tool.title,
          about: tool.description,
        },
        definition: {
          name: `${MCP_SERVER_NAME}-${tool.name}`,
          description: tool.description,
          schema: tool.inputSchema,
        },
        invoke: async (ctx: Context, args: Record<string, unknown>) => {
          return tool.execute(isRecord(args) ? args : {}, ctx);
        },
      })),
    );
  }

  private async registerPluginMcpClientEntry() {
    const mcpManager = (this.app as unknown as { aiManager?: { mcpManager?: AIMcpManagerLike } }).aiManager?.mcpManager;
    if (!mcpManager || typeof mcpManager.registerMCP !== 'function') {
      return;
    }

    try {
      await mcpManager.registerMCP({
        [MCP_SERVER_NAME]: {
          title: 'Elastic Report MCP',
          description: 'Dedicated MCP server for Kibana-style Elasticsearch reports and Data Views',
          transport: 'http',
          url: this.resolveInternalMcpUrl(),
          headers: {
            Authorization: 'Bearer {{ctx.request.token}}',
            'X-Role': '{{ctx.request.headers.x-role}}',
          },
          useUserContext: true,
          enabled: true,
        },
      });
    } catch (error) {
      this.app.logger?.warn?.('[plugin-elastic-report] Could not pre-register MCP client entry:', error);
    }
  }

  private async ensureCollectionSchema(collectionName: string) {
    const collection = this.db.getCollection(collectionName);
    if (!collection) return;

    const queryInterface = this.db.sequelize.getQueryInterface();
    const tableName = collection.getTableNameWithSchema();
    let columns: Record<string, unknown> | null = null;

    try {
      columns = await queryInterface.describeTable(tableName);
    } catch {
      await collection.model.sync();
      columns = await queryInterface.describeTable(tableName);
    }

    for (const [attributeName, attribute] of Object.entries(collection.model.rawAttributes)) {
      const columnName = attribute.field || attributeName;
      if (columns && columnName in columns) {
        continue;
      }
      const columnDefinition: typeof attribute & { Model?: unknown; fieldName?: string } = { ...attribute };
      delete columnDefinition.Model;
      delete columnDefinition.fieldName;
      await queryInterface.addColumn(tableName, columnName, columnDefinition);
    }
  }

  private async ensureSchema() {
    for (const collectionName of this.schemaCollections) {
      await this.ensureCollectionSchema(collectionName);
    }
  }
}

export default PluginElasticReportServer;
