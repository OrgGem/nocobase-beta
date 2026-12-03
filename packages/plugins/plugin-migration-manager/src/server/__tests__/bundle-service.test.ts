/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import PluginMigrationManagerServer from '../plugin';

describe('MigrationBundleService & ACL integration', () => {
  let app: MockServer;
  let tempDir: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'nb-mig-bundle-'));
    app = await getApp({
      acl: true,
      database: { storage: join(tempDir, 'bundle.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'client',
        'ui-schema-storage',
        'flow-engine',
        [PluginMigrationManagerServer, { name: 'plugin-migration-manager' }],
      ],
      skipSupervisor: true,
    });
  });

  afterAll(async () => {
    if (app) {
      await app.destroy();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('denies unprivileged role access to migration actions and hides stack traces on error', async () => {
    const usersRepo = app.db.getRepository('users');
    const member = await usersRepo.create({
      values: {
        nickname: 'Member User',
        username: 'mig_member',
        email: 'mig_member@example.com',
        roles: ['member'],
      },
    });

    const memberAgent = await app.agent().login(member);
    const forbiddenRes = await memberAgent.set('X-Role', 'member').resource('migration').list();
    expect(forbiddenRes.status).toBe(403);

    const rootUser = await usersRepo.findOne({ filter: { id: 1 } });
    const rootAgent = await app.agent().login(rootUser);
    const badValidate = await rootAgent.set('X-Role', 'root').resource('migration').validate({ values: {} });
    expect(badValidate.status).toBe(400);
    expect(badValidate.body?.stack).toBeUndefined();
  });

  test('exports and imports 2-pass cross-collection relations, custom PK options, v2 flowModels, v1 uiSchemas, workflows, and group/link routes', async () => {
    const plugin = app.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;
    const collectionsRepo = app.db.getRepository('collections');
    const fieldsRepo = app.db.getRepository('fields');
    const workflowRepo = app.db.getRepository('workflows');
    const flowNodeRepo = app.db.getRepository('flow_nodes');
    const uiSchemaRepo = app.db.getRepository('uiSchemas') as unknown as {
      insert: (s: Record<string, unknown>) => Promise<unknown>;
      getJsonSchema: (uid: string) => Promise<Record<string, unknown> | null>;
    };
    const flowModelRepo = app.db.getRepository('flowModels') as unknown as {
      insertModel: (m: Record<string, unknown>) => Promise<unknown>;
      findModelById: (uid: string) => Promise<Record<string, unknown> | null>;
      remove: (uid: string) => Promise<unknown>;
    };
    const routeRepo = app.db.getRepository('desktopRoutes');

    // Create target collection "mig_topics" with custom string PK (autoGenId: false)
    await collectionsRepo.create({
      values: {
        name: 'mig_topics',
        title: 'Migration Topics',
        primaryKey: 'code',
        autoGenId: false,
        sortable: false,
      },
    });
    await fieldsRepo.create({
      values: {
        collectionName: 'mig_topics',
        name: 'code',
        type: 'string',
        primaryKey: true,
        interface: 'input',
      },
    });

    // Create "mig_articles" (alphabetically BEFORE "mig_topics"!) with belongsTo -> mig_topics
    await collectionsRepo.create({
      values: {
        name: 'mig_articles',
        title: 'Migration Articles',
      },
    });
    await fieldsRepo.create({
      values: {
        collectionName: 'mig_articles',
        name: 'headline',
        type: 'string',
        interface: 'input',
      },
    });
    await fieldsRepo.create({
      values: {
        collectionName: 'mig_articles',
        name: 'topic',
        type: 'belongsTo',
        interface: 'm2o',
        target: 'mig_topics',
        foreignKey: 'topicCode',
        targetKey: 'code',
      },
    });

    // Create two workflow revisions sharing key 'wf_order_notify' (one historical current:false, one active current:true)
    await workflowRepo.create({
      values: {
        key: 'wf_order_notify',
        title: 'Order Notify (Old)',
        type: 'collection',
        current: false,
        enabled: false,
        config: { collection: 'mig_articles', mode: 1 },
      },
    });
    const activeWf = await workflowRepo.create({
      values: {
        key: 'wf_order_notify',
        title: 'Order Notify',
        type: 'collection',
        current: true,
        enabled: true,
        config: { collection: 'mig_articles', mode: 1 },
      },
    });
    const n1 = await flowNodeRepo.create({
      values: {
        workflowId: activeWf.get('id'),
        key: 'node_echo_1',
        type: 'echo',
        title: 'Step 1',
        config: { value: 'hello' },
      },
    });
    const n2 = await flowNodeRepo.create({
      values: {
        workflowId: activeWf.get('id'),
        key: 'node_echo_2',
        type: 'echo',
        title: 'Step 2',
        upstreamId: n1.get('id'),
        config: { value: 'world' },
      },
    });
    await flowNodeRepo.update({
      filterByTk: n1.get('id') as number,
      values: { downstreamId: n2.get('id') },
    });

    // Create v1 uiSchema + group route (schemaUid: null) containing v1 page, v2 flowPage, and link
    await uiSchemaRepo.insert({
      'x-uid': 'v1_page_uid_1',
      type: 'void',
      'x-component': 'Page',
      properties: {
        grid1: {
          'x-uid': 'v1_grid_uid_1',
          type: 'void',
          'x-component': 'Grid',
        },
      },
    });

    const folderRoute = await routeRepo.create({
      values: {
        title: 'CRM Workspace',
        type: 'group',
        schemaUid: null,
      },
    });
    await routeRepo.create({
      values: {
        parentId: folderRoute.get('id'),
        title: 'Legacy V1 Dashboard',
        type: 'page',
        schemaUid: 'v1_page_uid_1',
      },
    });
    await routeRepo.create({
      values: {
        parentId: folderRoute.get('id'),
        title: 'Modern V2 Dashboard',
        type: 'flowPage',
        schemaUid: 'v2_flow_page_1',
      },
    });
    // Replace desktopRoutes.afterCreate stub with rich nested v2 FlowModel tree
    await flowModelRepo.remove('v2_flow_page_1');
    await flowModelRepo.insertModel({
      uid: 'v2_flow_page_1',
      use: 'RootPageModel',
      stepParams: { pageTitle: 'Modern CRM' },
      subModels: {
        grid: {
          uid: 'v2_flow_grid_1',
          use: 'BlockGridModel',
        },
      },
    });
    await routeRepo.create({
      values: {
        parentId: folderRoute.get('id'),
        title: 'External Docs',
        type: 'link',
        options: { href: 'https://docs.nocobase.com' },
      },
    });

    // Verify listAvailable includes group route (schemaUid: null) and ONLY current: true workflows
    const available = await plugin.bundleService.listAvailable();
    expect(available.workflows.filter((w) => w.key === 'wf_order_notify')).toHaveLength(1);
    expect(available.routes.some((r) => r.displayTitle === 'CRM Workspace' && r.runtime === 'group')).toBe(true);

    // Export full bundle
    const exported = await plugin.bundleService.exportBundle({
      collections: ['mig_articles', 'mig_topics'],
      workflows: [activeWf.get('id') as number],
      desktopRoutes: [folderRoute.get('id') as number],
    });

    expect(exported.collections).toHaveLength(2);
    expect(exported.workflows).toHaveLength(1);
    expect(exported.workflows?.[0].key).toBe('wf_order_notify');
    expect(exported.uiSchemas?.some((s) => s.rootUid === 'v1_page_uid_1')).toBe(true);
    expect(exported.flowModels?.some((m) => m.rootUid === 'v2_flow_page_1')).toBe(true);
    expect(exported.desktopRoutes).toHaveLength(1);

    // Import into a clean second NocoBase instance
    const targetDir = mkdtempSync(join(tmpdir(), 'nb-mig-target-'));
    const targetApp = await getApp({
      acl: true,
      database: { storage: join(targetDir, 'target.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'client',
        'ui-schema-storage',
        'flow-engine',
        [PluginMigrationManagerServer, { name: 'plugin-migration-manager' }],
      ],
      skipSupervisor: true,
    });

    try {
      const targetPlugin = targetApp.pm.get(PluginMigrationManagerServer) as PluginMigrationManagerServer;

      // Preview first
      const previewRes = await targetPlugin.bundleService.importBundle(exported, { preview: true });
      expect(previewRes.success).toBe(true);
      expect(previewRes.summary.totalCreated).toBeGreaterThanOrEqual(6);

      // Actual import (overwrite: false)
      const importRes = await targetPlugin.bundleService.importBundle(exported, {
        preview: false,
        overwrite: false,
      });
      expect(importRes.success).toBe(true);
      expect(importRes.summary.totalFailed).toBe(0);

      // Verify mig_topics custom PK & mig_articles belongsTo created properly AND physical SQL tables + REST endpoints work immediately without restart
      expect(targetApp.db.hasCollection('mig_topics')).toBe(true);
      expect(targetApp.db.hasCollection('mig_articles')).toBe(true);
      const targetTopics = await targetApp.db.getRepository('collections').findOne({ filter: { name: 'mig_topics' } });
      expect(targetTopics?.get('autoGenId')).toBe(false);
      const targetRel = await targetApp.db
        .getRepository('fields')
        .findOne({ filter: { collectionName: 'mig_articles', name: 'topic' } });
      expect(targetRel?.get('target')).toBe('mig_topics');

      await targetApp.db.getRepository('mig_topics').create({
        values: { code: 'OPS', title: 'Operations' },
      });
      await targetApp.db.getRepository('mig_articles').create({
        values: { headline: 'Zero Downtime Import', topicCode: 'OPS' },
      });

      const targetRoot = await targetApp.db.getRepository('users').findOne({ filter: { id: 1 } });
      const targetAgent = await targetApp.agent().login(targetRoot);
      const liveListRes = await targetAgent
        .set('X-Role', 'root')
        .resource('mig_articles')
        .list({ appends: ['topic'] });
      expect(liveListRes.status).toBe(200);
      expect(liveListRes.body?.data?.[0]?.headline).toBe('Zero Downtime Import');
      expect(liveListRes.body?.data?.[0]?.topic?.code).toBe('OPS');

      // Verify peer HA node ClusterSyncService reloads runtime collection metadata via CollectionRepository.load
      targetApp.db.removeCollection('mig_topics');
      expect(targetApp.db.hasCollection('mig_topics')).toBe(false);
      await targetPlugin.clusterSync.reloadLocal({
        collections: true,
        collectionNames: ['mig_topics', 'mig_articles'],
      });
      expect(targetApp.db.hasCollection('mig_topics')).toBe(true);

      // Verify workflow preserved exact key 'wf_order_notify' and starts disabled for safety
      const targetWf = await targetApp.db
        .getRepository('workflows')
        .findOne({ filter: { key: 'wf_order_notify', current: true } });
      expect(targetWf).toBeTruthy();
      expect(targetWf?.get('enabled')).toBe(false);

      // Verify v2 FlowModel & v1 UISchema exist on target
      const targetFlowRepo = targetApp.db.getRepository('flowModels') as unknown as {
        findModelById: (uid: string) => Promise<Record<string, unknown> | null>;
      };
      const restoredModel = await targetFlowRepo.findModelById('v2_flow_page_1');
      expect(restoredModel).toBeTruthy();

      // Re-importing with overwrite: false skips existing items without duplicating group/link routes or deleting schemas
      const secondImport = await targetPlugin.bundleService.importBundle(exported, {
        preview: false,
        overwrite: false,
      });
      expect(secondImport.results.uiSchemas.skipped).toBe(1);
      expect(secondImport.results.flowModels.skipped).toBe(1);
      expect(secondImport.results.workflows.skipped).toBe(1);
      expect(secondImport.results.desktopRoutes.created).toBe(0);
      expect(secondImport.results.desktopRoutes.skipped).toBe(4);

      // Detect field schema conflict AND reject tampered SHA-256 checksum when incoming field type changes
      const mutated = structuredClone(exported);
      const artCol = mutated.collections?.find((c) => c.name === 'mig_articles');
      const headlineField = artCol?.fields?.find((f) => f.name === 'headline');
      if (headlineField) {
        headlineField.type = 'integer';
      }
      const conflictValidation = await targetPlugin.bundleService.validateBundle(mutated);
      expect(conflictValidation.valid).toBe(false);
      expect(conflictValidation.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ category: 'transport', name: 'sha256' })]),
      );
      expect(conflictValidation.hasConflicts).toBe(true);
      expect(conflictValidation.conflicts).toEqual(
        expect.arrayContaining([expect.objectContaining({ collection: 'mig_articles', field: 'headline' })]),
      );

      delete mutated.sha256;
      const unsignedConflictValidation = await targetPlugin.bundleService.validateBundle(mutated);
      expect(unsignedConflictValidation.valid).toBe(true);
      expect(unsignedConflictValidation.hasConflicts).toBe(true);

      // Block dangerous javascript: URL in link routes
      const malicious = structuredClone(exported);
      malicious.desktopRoutes = [
        {
          title: 'XSS Link',
          type: 'link',
          options: { href: 'javascript:alert(1)' },
        },
      ];
      const maliciousRes = await targetPlugin.bundleService.importBundle(malicious, { preview: false });
      expect(maliciousRes.success).toBe(false);
      expect(maliciousRes.validation.valid).toBe(false);
    } finally {
      await targetApp.destroy();
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});
