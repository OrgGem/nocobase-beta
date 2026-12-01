// SPDX-License-Identifier: Apache-2.0

import { DataSource, CollectionManager } from '@nocobase/data-source-manager';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { getLogsRuntime } from '../controllers/logs';
import Plugin from '../plugin';

class MockNonSqlCollectionManager extends CollectionManager {
  constructor() {
    super({});
    this.defineCollection({
      name: 'esLogs',
      title: 'ES Logs',
      fields: [
        { name: 'id', type: 'string', primaryKey: true },
        { name: 'message', type: 'string' },
      ],
    });
  }
}

class MockNonSqlDataSource extends DataSource {
  createCollectionManager() {
    return new MockNonSqlCollectionManager();
  }
}

let app: MockServer;
let admin: ReturnType<MockServer['agent']>;
let reader: ReturnType<MockServer['agent']>;

beforeAll(async () => {
  app = await createMockServer({
    acl: true,
    plugins: [
      'field-sort',
      'file-manager',
      'system-settings',
      'users',
      'auth',
      'acl',
      'data-source-manager',
      'data-source-main',
      'error-handler',
      [Plugin, { name: 'plugin-database-plus-manager' }],
    ],
  });

  const invoices = app.db.collection({
    name: 'dpmAuditInvoices',
    title: 'Audit Invoices',
    fields: [
      { name: 'code', type: 'string' },
      { name: 'amount', type: 'integer' },
      { name: 'apiSecret', type: 'string' },
    ],
  });
  await invoices.sync();

  const nonSqlDs = new MockNonSqlDataSource({ name: 'ext_es', displayName: 'External ES', acl: false });
  await app.dataSourceManager.add(nonSqlDs);

  await app.db.getRepository('roles').create({ values: { name: 'dpm-log-viewer', title: 'Viewer' } });
  const viewerUser = await app.db
    .getRepository('users')
    .create({ values: { username: 'dpm-viewer-user', roles: ['dpm-log-viewer'] } });

  app.acl.define({
    role: 'dpm-log-viewer',
    actions: {
      'dpmAuditInvoices:list': {},
    },
  });

  admin = await app.agent().login(1);
  reader = await app.agent().login(viewerUser, 'dpm-log-viewer');
}, 120000);

afterAll(async () => {
  await app?.destroy();
});

it('lists non-SQL external datasources and collections without throwing SQL errors', async () => {
  const res = await admin.resource('databasePlusManager').statistics({
    dataSource: 'ext_es',
    includeSystem: false,
  });
  expect(res.status).toBe(200);
  expect(res.body.data.isSql).toBe(false);
  expect(res.body.data.collections).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'esLogs' })]));
  expect(res.body.data.dataSources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'main', isSql: true }),
      expect.objectContaining({ key: 'ext_es', isSql: false }),
    ]),
  );
});

it('enforces ACL on logs endpoints for non-privileged roles', async () => {
  const deniedDashboard = await reader.resource('databasePlusManager').logsDashboard({ dataSource: 'main' });
  expect(deniedDashboard.status).toBe(403);

  const deniedAudit = await reader.resource('databasePlusManager').logsAuditList({ dataSource: 'main' });
  expect(deniedAudit.status).toBe(403);
});

it('captures audit diffs with sensitive masking, skips zero-diff updates, traces reqId, and runs AI diagnostics', async () => {
  const created = await admin
    .resource('dpmAuditInvoices')
    .create({
      values: { code: 'INV-001', amount: 150, apiSecret: 'top-secret-token' },
    })
    .set('x-request-id', 'trace-inv-create-001');
  expect(created.status).toBe(200);
  const recordId = created.body.data.id;

  const updated = await admin
    .resource('dpmAuditInvoices')
    .update({
      filterByTk: recordId,
      values: { amount: 300, apiSecret: 'rotated-secret' },
    })
    .set('x-request-id', 'trace-inv-update-001');
  expect(updated.status).toBe(200);

  // Zero-diff update should be skipped
  await admin.resource('dpmAuditInvoices').update({
    filterByTk: recordId,
    values: { amount: 300 },
  });

  const auditRes = await admin.resource('databasePlusManager').logsAuditList({
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
  });
  expect(auditRes.status).toBe(200);
  expect(auditRes.body.data).toHaveLength(2);
  expect(auditRes.body.meta).toMatchObject({ total: 2 });

  const filteredUpdateRes = await admin.resource('databasePlusManager').logsAuditList({
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
    actionName: 'update',
  });
  expect(filteredUpdateRes.status).toBe(200);
  expect(filteredUpdateRes.body.data).toHaveLength(1);
  expect(filteredUpdateRes.body.data[0].actionName).toBe('update');

  const updateAudit = auditRes.body.data.find((r: { actionName: string }) => r.actionName === 'update');
  expect(updateAudit).toBeDefined();
  expect(updateAudit.diff).toMatchObject({
    amount: { old: 150, new: 300 },
    apiSecret: { old: '******', new: '******' },
  });

  const traceRes = await admin.resource('databasePlusManager').logsTrace({
    reqId: 'trace-inv-update-001',
  });
  expect(traceRes.status).toBe(200);
  expect(traceRes.body.data.found).toBe(true);
  expect(traceRes.body.data.timeline.length).toBeGreaterThanOrEqual(2);

  // Lower slow query threshold to 0ms momentarily to verify Slow SQL capture
  const cfgSave = await admin.resource('databasePlusManager').logsUpdateConfigs({
    dataSource: 'main',
    configs: { slow_query_threshold_ms: 0, slow_query_enabled: true },
  });
  expect(cfgSave.status).toBe(200);

  await admin.resource('dpmAuditInvoices').list();

  const slowRes = await admin.resource('databasePlusManager').logsSlowQueries({
    dataSource: 'main',
  });
  expect(slowRes.status).toBe(200);
  expect(slowRes.body.data.length).toBeGreaterThan(0);

  const dashRes = await admin.resource('databasePlusManager').logsDashboard({
    dataSource: 'main',
  });
  expect(dashRes.status).toBe(200);
  expect(dashRes.body.data.summary.todayAuditCount).toBeGreaterThanOrEqual(2);

  const aiRes = await admin.resource('databasePlusManager').logsAiAnalyze({
    logText: "SELECT * FROM dpmAuditInvoices WHERE code LIKE '%001' ORDER BY id OFFSET 20000",
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
    recordType: 'slow_sql',
    forceHeuristic: true,
  });
  expect(aiRes.status).toBe(200);
  expect(aiRes.body.data.schemaAttached).toBe(true);
  expect(aiRes.body.data.analysisReport).toContain('Keyset / Cursor Pagination');

  const ssrfTest = await admin.resource('databasePlusManager').logsTestAlert({
    name: 'SSRF Block Check',
    channelType: 'custom_webhook',
    channelConfig: { webhookUrl: 'http://127.0.0.1:9999/internal' },
  });
  expect(ssrfTest.status).toBe(200);
  expect(ssrfTest.body.data.success).toBe(false);
  expect(ssrfTest.body.data.error).toMatch(/private\/loopback/i);
});

it('archives and offloads logs & audit records via NocoBase File Storage with online preview and DB restore', async () => {
  const storageOpts = await admin.resource('databasePlusManager').logsStorageOptions();
  expect(storageOpts.status).toBe(200);
  expect(storageOpts.body.data.fileManagerAvailable).toBe(true);
  expect(storageOpts.body.data.storages).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'local', type: 'local' })]),
  );

  const testConn = await admin.resource('databasePlusManager').logsTestStorage({
    storageName: 'local',
    subPath: 'dpm-test-logs',
  });
  expect(testConn.status).toBe(200);
  expect(testConn.body.data.success).toBe(true);

  // 1. Test Backup Copy mode: keeps local audit rows while creating .jsonl.gz archive
  const saveBackupCfg = await admin.resource('databasePlusManager').logsUpdateConfigs({
    dataSource: 'main',
    configs: {
      storage_mode: 'backup_copy',
      external_storage_name: 'local',
      external_storage_sub_path: 'dpm-test-logs',
      external_include_db_logs: true,
    },
  });
  expect(saveBackupCfg.status).toBe(200);

  const backupSync = await admin.resource('databasePlusManager').logsSyncExternalStorage({
    dataSource: 'main',
    modeOverride: 'backup_copy',
    storageNameOverride: 'local',
    includeActiveToday: true,
    includeFiles: false,
    hotHoursOverride: 0,
  });
  expect(backupSync.status).toBe(200);
  expect(backupSync.body.data.executed).toBe(true);
  expect(backupSync.body.data.uploadedDbBatches).toBeGreaterThanOrEqual(1);
  expect(backupSync.body.data.purgedDbRows).toBe(0);

  // Local audit rows for dpmAuditInvoices are still intact in backup_copy mode
  const stillLocal = await admin.resource('databasePlusManager').logsAuditList({
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
  });
  expect(stillLocal.body.data).toHaveLength(2);

  // 2. Test Offload External mode: uploads archive and purges local DB rows immediately
  const offloadSync = await admin.resource('databasePlusManager').logsSyncExternalStorage({
    dataSource: 'main',
    modeOverride: 'offload_external',
    storageNameOverride: 'local',
    includeActiveToday: true,
    includeFiles: false,
    hotHoursOverride: 0,
  });
  expect(offloadSync.status).toBe(200);
  expect(offloadSync.body.data.executed).toBe(true);
  expect(offloadSync.body.data.purgedDbRows).toBeGreaterThanOrEqual(2);

  const purgedLocal = await admin.resource('databasePlusManager').logsAuditList({
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
  });
  expect(purgedLocal.body.data).toHaveLength(0);

  // List external archives and stream-preview lines directly from the .gz object
  const backupsList = await admin.resource('databasePlusManager').logsListBackups({
    dataSource: 'main',
    backupType: 'audit_jsonl',
  });
  expect(backupsList.status).toBe(200);
  expect(backupsList.body.data.length).toBeGreaterThanOrEqual(1);

  const offloadedAuditBackup = backupsList.body.data.find((item: { localPurged: boolean }) => item.localPurged);
  expect(offloadedAuditBackup).toBeDefined();

  const previewRes = await admin.resource('databasePlusManager').logsPreviewBackup({
    id: offloadedAuditBackup.id,
    keyword: 'dpmAuditInvoices',
  });
  expect(previewRes.status).toBe(200);
  expect(previewRes.body.data.lines.length).toBeGreaterThanOrEqual(2);

  // Restore offloaded audit records back into dpmAuditLogs
  const restoreRes = await admin.resource('databasePlusManager').logsRestoreBackup({
    id: offloadedAuditBackup.id,
  });
  expect(restoreRes.status).toBe(200);
  expect(restoreRes.body.data.restoredCount).toBeGreaterThanOrEqual(2);

  const restoredAudit = await admin.resource('databasePlusManager').logsAuditList({
    dataSource: 'main',
    collectionName: 'dpmAuditInvoices',
  });
  expect(restoredAudit.body.data.length).toBeGreaterThanOrEqual(2);

  // Delete external archive cleanly
  const deleteRes = await admin.resource('databasePlusManager').logsDeleteBackup({
    id: offloadedAuditBackup.id,
  });
  expect(deleteRes.status).toBe(200);

  // 3. Test per-DataSource log file (.log.gz) offload + truncation + remote preview
  const runtime = getLogsRuntime(app);
  if (!runtime) {
    throw new Error('Expected logs runtime to be initialized');
  }
  await runtime.readerService.appendDataSourceLog(
    'ext_es',
    'operations',
    JSON.stringify({ level: 'info', message: 'ext_es sample operation for offload test', dataSourceKey: 'ext_es' }),
  );

  const fileOffloadSync = await admin.resource('databasePlusManager').logsSyncExternalStorage({
    dataSource: 'ext_es',
    modeOverride: 'offload_external',
    storageNameOverride: 'local',
    includeActiveToday: true,
    includeFiles: true,
    hotHoursOverride: 0,
  });
  expect(fileOffloadSync.status).toBe(200);
  expect(fileOffloadSync.body.data.uploadedFiles).toBeGreaterThanOrEqual(1);
  expect(fileOffloadSync.body.data.purgedLocalFiles).toBeGreaterThanOrEqual(1);

  const fileBackups = await admin.resource('databasePlusManager').logsListBackups({
    dataSource: 'ext_es',
    backupType: 'log_file',
  });
  expect(fileBackups.status).toBe(200);
  expect(fileBackups.body.data.length).toBeGreaterThanOrEqual(1);

  const filePreview = await admin.resource('databasePlusManager').logsPreviewBackup({
    id: fileBackups.body.data[0].id,
    keyword: 'ext_es sample operation',
  });
  expect(filePreview.status).toBe(200);
  expect(filePreview.body.data.lines.length).toBeGreaterThanOrEqual(1);

  const fileDel = await admin.resource('databasePlusManager').logsDeleteBackup({
    id: fileBackups.body.data[0].id,
  });
  expect(fileDel.status).toBe(200);
});
