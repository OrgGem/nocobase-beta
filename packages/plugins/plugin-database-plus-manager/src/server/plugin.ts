// SPDX-License-Identifier: Apache-2.0

import { resolve } from 'node:path';
import { Plugin } from '@nocobase/server';
import settings from './collections/database-plus-manager-settings';
import { DPM_LOG_COLLECTION_LIST } from './collections/dpm-log-collections';
import { logsActions, registerLogsRuntime, type LogsRuntimeServices } from './controllers/logs';
import { createAuditLogMiddleware } from './middlewares/audit-log';
import { SlowQueryMonitor } from './middlewares/slow-query';
import {
  cursorPaginationAction,
  loadStoredPaginationSettings,
  resetPaginationSettingsCache,
  default as resource,
} from './resources/database-plus-manager';
import { AIAnalyzerService } from './services/ai-analyzer.service';
import { AlertService } from './services/alert.service';
import { AuditExportService } from './services/audit-export.service';
import { LogConfigService } from './services/log-config.service';
import { LogExternalStorageService } from './services/log-external-storage.service';
import { LogReaderService } from './services/log-reader.service';
import { LogRetentionService } from './services/log-retention.service';
import { LogsDashboardService } from './services/logs-dashboard.service';
import { TraceService } from './services/trace.service';
import { buildCollectionOverrideKey, type DataSourceEntryLike } from './utils/datasource';

const PAGINATION_ACL_SNIPPET = 'pm.plugin-database-plus-manager';
const CURSOR_ACL_SNIPPET = 'pm.plugin-database-plus-manager.cursor';
const LIST_HOOKED_MANAGERS = new WeakSet<object>();

function isCursorMode(value: unknown): value is 'keyset' | 'cursor' {
  return value === 'keyset' || value === 'cursor';
}

export async function listPaginationOverride(ctx, next) {
  const params = ctx.action?.params || {};
  if (
    params.paginate === false ||
    params.paginate === 'false' ||
    ctx.action.resourceName.includes('.') ||
    ctx.action.sourceId != null
  ) {
    await next();
    return;
  }

  let effectiveMode = params.paginationMode;
  let defaultLimit: number | undefined;
  if (effectiveMode === 'auto' || effectiveMode === 'default') {
    const stored = await loadStoredPaginationSettings(ctx.app?.db ?? ctx.db);
    const dsKey =
      (typeof ctx.dataSource?.name === 'string' && ctx.dataSource.name
        ? ctx.dataSource.name
        : ctx.get?.('x-data-source')) || 'main';
    const scopedKey = buildCollectionOverrideKey(dsKey, ctx.action.resourceName);
    effectiveMode =
      stored.collectionModes[scopedKey] ?? stored.collectionModes[ctx.action.resourceName] ?? stored.paginationMode;
    defaultLimit = stored.defaultLimit;
  }

  if (!isCursorMode(effectiveMode)) {
    await next();
    return;
  }

  ctx.action.params = {
    ...params,
    paginationMode: effectiveMode,
    ...(params.limit === undefined && defaultLimit !== undefined ? { limit: defaultLimit } : {}),
  };
  await cursorPaginationAction(ctx, async () => undefined);
}

export class PluginDatabasePlusManagerServer extends Plugin {
  public logsRuntime?: LogsRuntimeServices;

  private handleAfterStart = async () => {
    if (!this.logsRuntime) return;
    await this.logsRuntime.configService.init();
    this.logsRuntime.retentionService.startScheduler();
  };

  private handleBeforeStop = async () => {
    this.logsRuntime?.retentionService.stopScheduler();
    await this.logsRuntime?.slowQueryMonitor.stop();
  };

  async beforeLoad() {
    resetPaginationSettingsCache();
    this.db.addMigrations({
      namespace: 'plugin-database-plus-manager',
      directory: resolve(__dirname, 'migrations'),
      context: { plugin: this },
    });
  }

  async load() {
    this.db.collection(settings);
    for (const col of DPM_LOG_COLLECTION_LIST) {
      this.db.collection(col);
    }

    const configService = new LogConfigService(this.app);
    const readerService = new LogReaderService(this.app);
    const externalStorageService = new LogExternalStorageService(this.app, configService, readerService);
    const retentionService = new LogRetentionService(this.app, configService);
    retentionService.setExternalStorageService(externalStorageService);
    const alertService = new AlertService(this.app);
    const aiAnalyzerService = new AIAnalyzerService(this.app, configService);
    alertService.setAIAnalyzer(aiAnalyzerService);

    const slowQueryMonitor = new SlowQueryMonitor(this.app, configService, readerService, alertService);
    const traceService = new TraceService(this.app, readerService);
    const dashboardService = new LogsDashboardService(this.app, readerService, slowQueryMonitor);
    const auditExportService = new AuditExportService(this.app);

    configService.setScheduleChangeListener(() => {
      retentionService.startScheduler();
    });

    this.logsRuntime = {
      configService,
      readerService,
      retentionService,
      externalStorageService,
      slowQueryMonitor,
      traceService,
      dashboardService,
      auditExportService,
      alertService,
      aiAnalyzerService,
    };
    registerLogsRuntime(this.app, this.logsRuntime);

    this.app.resourceManager.define(resource);
    this.app.acl.allow('databasePlusManager', 'cursor', 'loggedIn');
    this.app.acl.registerSnippet({
      name: CURSOR_ACL_SNIPPET,
      actions: ['databasePlusManager:cursor'],
    });

    const logActionNames = Object.keys(logsActions).map((name) => `databasePlusManager:${name}`);
    this.app.acl.registerSnippet({
      name: PAGINATION_ACL_SNIPPET,
      actions: [
        'databasePlusManager:getSettings',
        'databasePlusManager:saveSettings',
        'databasePlusManager:cursor',
        'databasePlusManager:statistics',
        'databasePlusManager:listIndexes',
        'databasePlusManager:addIndex',
        'databasePlusManager:removeIndex',
        'databasePlusManager:runSql',
        'databasePlusManager:aggregate',
        ...logActionNames,
      ],
    });

    this.attachPaginationOverrideToResourceManager(this.app.resourceManager);
    if (this.app.dataSourceManager?.afterAddDataSource) {
      this.app.dataSourceManager.afterAddDataSource((ds) => {
        const entry = ds as unknown as DataSourceEntryLike;
        if (entry.resourceManager) {
          this.attachPaginationOverrideToResourceManager(entry.resourceManager);
        }
      });
    }

    const auditMiddleware = createAuditLogMiddleware(
      this.app,
      configService,
      readerService,
      () => this.logsRuntime?.alertService,
    );
    if (this.app.dataSourceManager?.use) {
      this.app.dataSourceManager.use(auditMiddleware, { tag: 'dpmAuditLog', after: 'acl' });
    }
    this.app.resourcer.use(auditMiddleware, { tag: 'dpmAuditLogMain', after: 'acl' });

    slowQueryMonitor.install();

    this.app.on('afterStart', this.handleAfterStart);
    this.app.on('beforeStop', this.handleBeforeStop);
  }

  private attachPaginationOverrideToResourceManager(rm: {
    registerPreActionHandler?: (
      actionName: string,
      handler: (ctx: unknown, next: () => Promise<unknown>) => Promise<unknown>,
      options?: Record<string, unknown>,
    ) => void;
  }) {
    if (!rm || typeof rm.registerPreActionHandler !== 'function' || LIST_HOOKED_MANAGERS.has(rm)) {
      return;
    }
    LIST_HOOKED_MANAGERS.add(rm);
    rm.registerPreActionHandler('list', listPaginationOverride, { after: 'acl' });
  }

  async install() {
    const repo = this.db.getRepository('databasePlusManagerSettings');
    if (!(await repo.findOne())) {
      await repo.create({ values: { paginationMode: 'offset', defaultLimit: 50, collectionModes: {} } });
    }
    await this.logsRuntime?.configService.init();
  }

  async afterEnable() {
    await this.logsRuntime?.configService.init();
    this.logsRuntime?.retentionService.startScheduler();
  }

  async afterDisable() {
    this.logsRuntime?.retentionService.stopScheduler();
  }

  async remove() {
    this.logsRuntime?.retentionService.stopScheduler();
  }
}

export default PluginDatabasePlusManagerServer;
