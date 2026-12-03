/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { FlowModelRepository } from '../../../../@nocobase/plugin-flow-engine/src/server/repository';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { REPORT_DESTINATION_CONTEXT } from '../../shared/constants';
import PluginElasticReportServer from '../plugin';

describe('Elastic Report native AI tools', () => {
  let app: MockServer;
  beforeAll(async () => {
    app = await createMockServer({
      acl: true,
      plugins: [
        'error-handler',
        'users',
        'auth',
        'client',
        'ui-layout',
        'field-sort',
        'acl',
        'ui-schema-storage',
        'flow-engine',
        'system-settings',
        'data-source-main',
        'data-source-manager',
        [PluginElasticReportServer, { name: 'plugin-elastic-report' }],
      ],
    });
    await app.db.getRepository('roles').create({ values: { name: 'report-builder', snippets: ['pm.elastic-report'] } });
  });
  afterAll(async () => {
    await app?.destroy();
  });
  it('adds the selected report to the attached tab once and checks both report and page permissions on retries', async () => {
    const routes = app.db.getRepository('desktopRoutes');
    const flows = app.db.getRepository<FlowModelRepository>('flowModels');
    const uiLayouts = ['admin-layout-model'];
    const page = await routes.create({ values: { type: 'flowPage', schemaUid: 'new-page', uiLayouts } });
    const tabs = [];
    for (const schemaUid of ['first-tab', 'target-tab']) {
      tabs.push(await routes.create({ values: { type: 'tabs', parentId: page.get('id'), schemaUid, uiLayouts } }));
    }
    const dv = await app.db.getRepository('esReportDataViews').create({
      values: { title: 'QA', dataSourceKey: 'qa', indexPattern: 'qa-*', allowedRoles: ['add-designer'] },
    });
    const reports = app.db.getRepository('esReports');
    const report = await reports.create({
      values: { title: 'Chosen', dataViewId: dv.get('id'), published: false, spec: { visualization: 'metric' } },
    });
    const target = { pageUid: 'new-page', tabUid: 'target-tab', reportId: report.get('id') };
    const selection = { type: REPORT_DESTINATION_CONTEXT, uid: target.tabUid, content: target };
    const tool = await app.aiManager.toolsManager.getTools('elastic-report-es_add_report_block');
    expect(tool.defaultPermission).toBe('ASK');
    const invoke = (role: string, args = target, workContext = [selection]) =>
      tool.invoke(
        {
          state: { currentUser: { id: 7 }, currentRole: role, currentRoles: [role] },
          action: { params: { values: { messages: [{ role: 'user', workContext }] } } },
        } as unknown as Context,
        args,
        { toolCallId: 'add', writer: vi.fn() },
      );
    for (const role of ['add-designer', 'add-viewer']) {
      await app.db
        .getRepository('roles')
        .create({ values: { name: role, snippets: role === 'add-designer' ? ['ui.flowModels'] : [] } });
      for (const route of [page, tabs[0]]) {
        await app.db
          .getRepository('rolesDesktopRoutes')
          .create({ values: { roleName: role, desktopRouteId: route.get('id') } });
      }
    }
    await expect(invoke('add-designer')).rejects.toMatchObject({ status: 403 });
    for (const roleName of ['add-designer', 'add-viewer']) {
      await app.db
        .getRepository('rolesDesktopRoutes')
        .create({ values: { roleName, desktopRouteId: tabs[1].get('id') } });
    }
    await expect(invoke('add-designer')).rejects.toMatchObject({ status: 403 }); // draft
    await reports.update({ filterByTk: report.get('id'), values: { published: true } });
    await expect(invoke('add-viewer')).rejects.toMatchObject({ status: 403 });
    await expect(invoke('add-designer', target, [])).rejects.toMatchObject({ status: 400 });
    await expect(invoke('add-designer', target, [selection, selection])).rejects.toMatchObject({ status: 400 });
    await expect(invoke('add-designer', { ...target, tabUid: 'first-tab' })).rejects.toMatchObject({ status: 400 });
    await expect(invoke('add-designer', { ...target, reportId: 'other' })).rejects.toMatchObject({ status: 400 });
    const wrongPage = { ...target, pageUid: 'another-page' };
    await expect(invoke('add-designer', wrongPage, [{ ...selection, content: wrongPage }])).rejects.toMatchObject({
      status: 403,
    });
    expect(await flows.findModelByParentId('target-tab', { subKey: 'grid' })).toBeNull();
    const results = app.db.inDialect('sqlite')
      ? [await invoke('add-designer'), await invoke('add-designer')]
      : await Promise.all([invoke('add-designer'), invoke('add-designer')]);
    expect(results.map((x) => x.created).sort()).toEqual([false, true]);
    const { gridUid, blockUid } = results[0];
    expect(results[1]).toMatchObject({ ...target, gridUid, blockUid });
    const grid = await flows.findModelByParentId('target-tab', { subKey: 'grid' });
    expect(grid.subModels.items).toHaveLength(1);
    expect(grid.subModels.items[0]).toMatchObject({
      uid: blockUid,
      use: 'ElasticReportBlockModel',
      stepParams: { elasticReportBlockSettings: { editReport: { reportId: report.get('id') } } },
    });
    expect(await flows.findModelByParentId('first-tab', { subKey: 'grid' })).toBeNull();
    await app.db
      .getRepository('esReportDataViews')
      .update({ filterByTk: dv.get('id'), values: { allowedRoles: ['finance'] } });
    await expect(invoke('add-designer')).rejects.toMatchObject({ status: 403 });
  });
  it('saves native-tool drafts in Settings and reconfigures only the picked block on its authorized page', async () => {
    const pick = [{ type: 'flow-model', uid: 'picked' }];
    const context = (role: string, workContext = pick) =>
      ({
        state: { currentUser: { id: 1 }, currentRole: role, currentRoles: [role] },
        action: { params: { values: { messages: [{ role: 'user', workContext }] } } },
      }) as unknown as Context;
    const invoke = async (name: string, ctx: Context, args: Record<string, unknown>) => {
      const tool = await app.aiManager.toolsManager.getTools('elastic-report-es_' + name);
      return tool.invoke(ctx, args, { toolCallId: 'test', writer: vi.fn() });
    };
    const dataView = await app.db.getRepository('esReportDataViews').create({
      values: { title: 'Native tool view', dataSourceKey: 'es_logs_cluster', indexPattern: 'logs-*' },
    });
    const builder = context('report-builder');
    const inputs = { title: 'Native tool draft', dataViewId: dataView.get('id'), spec: { visualization: 'table' } };
    await expect(invoke('save_report', context('report-viewer'), inputs)).rejects.toMatchObject({ status: 403 });
    const { report } = await invoke('save_report', builder, { ...inputs, published: false, description: 'Keep me' });
    const updated = await invoke('save_report', builder, { ...inputs, id: report.id, title: 'Updated draft' });
    expect(updated.report).toMatchObject({ published: false, description: 'Keep me' });
    const persisted = await app.db.getRepository('esReports').findOne({ filterByTk: report.id });
    expect(persisted.toJSON()).toMatchObject({ title: 'Updated draft', published: false });

    const routes = app.db.getRepository('desktopRoutes');
    const uiLayouts = ['admin-layout-model'];
    const page = await routes.create({ values: { type: 'flowPage', schemaUid: 'sales', title: 'Sales', uiLayouts } });
    const tab = await routes.create({
      values: { type: 'tabs', schemaUid: 'sales-tab', parentId: page.get('id'), uiLayouts },
    });
    const flows = app.db.getRepository<FlowModelRepository>('flowModels');
    const stepParams = {
      anotherFlow: { anotherStep: { keep: true } },
      elasticReportBlockSettings: { editReport: { reportId: report.id } },
    };
    await flows.upsertModel({
      uid: 'sales-tab',
      use: 'RootPageTabModel',
      subModels: {
        grid: {
          uid: 'grid',
          use: 'BlockGridModel',
          subModels: {
            items: ['picked', 'sibling', 'empty'].map((uid) => ({
              uid,
              use: 'ElasticReportBlockModel',
              stepParams: uid === 'empty' ? {} : stepParams,
            })),
          },
        },
      },
    });
    await app.db.getRepository('roles').create({ values: { name: 'block-designer', snippets: ['ui.flowModels'] } });
    const designer = context('block-designer');
    const args = {
      blockUid: 'picked',
      pageUid: 'sales',
      expected: { showToolbar: true },
      changes: { showToolbar: false },
    };
    await expect(invoke('describe_block', designer, { blockUid: 'picked' })).rejects.toMatchObject({ status: 403 });
    for (const roleName of ['block-designer', 'report-builder']) {
      await app.db.getRepository('rolesDesktopRoutes').firstOrCreate({
        filterKeys: ['roleName', 'desktopRouteId'],
        values: { roleName, desktopRouteId: page.get('id') },
      });
      await app.db.getRepository('rolesDesktopRoutes').firstOrCreate({
        filterKeys: ['roleName', 'desktopRouteId'],
        values: { roleName, desktopRouteId: tab.get('id') },
      });
    }
    expect(await invoke('describe_block', designer, { blockUid: 'picked' })).toMatchObject({
      pageUid: 'sales',
      canConfigure: true,
      settings: { reportId: null, showToolbar: true },
    });
    await expect(
      invoke('configure_block', designer, { ...args, changes: { reportId: report.id }, expected: { reportId: null } }),
    ).rejects.toMatchObject({ status: 403 });
    await invoke('save_report', builder, { ...inputs, id: report.id, published: true });
    const empty = context('block-designer', [{ type: 'flow-model', uid: 'empty' }]);
    const bind = {
      blockUid: 'empty',
      pageUid: 'sales',
      expected: { reportId: null },
      changes: { reportId: report.id },
    };
    await invoke('configure_block', empty, bind);
    expect((await flows.findModelById('empty')).stepParams.elasticReportBlockSettings.editReport.reportId).toBe(
      report.id,
    );
    await invoke('save_report', builder, { ...inputs, id: report.id, allowedRoles: ['finance-viewer'] });
    await expect(invoke('configure_block', empty, bind)).rejects.toMatchObject({ status: 403 });
    await expect(invoke('configure_block', builder, args)).rejects.toMatchObject({ status: 403 });
    await expect(invoke('configure_block', designer, { ...args, pageUid: 'wrong' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(invoke('configure_block', designer, { ...args, blockUid: 'sibling' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(invoke('configure_block', context('block-designer', []), args)).rejects.toMatchObject({ status: 400 });
    await invoke('configure_block', designer, args);
    await invoke('configure_block', designer, args);
    const picked = await flows.findModelById('picked');
    expect(picked.stepParams).toEqual({
      ...stepParams,
      elasticReportBlockSettings: { editReport: { reportId: report.id, showToolbar: false } },
    });
    expect((await flows.findModelById('sibling')).stepParams).toEqual(stepParams);
    await expect(
      invoke('configure_block', designer, {
        ...args,
        changes: { use: 'OtherModel' },
        expected: { use: 'ElasticReportBlockModel' },
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      invoke('configure_block', designer, { ...args, expected: { syncGroup: 'stale' }, changes: { syncGroup: 'new' } }),
    ).rejects.toMatchObject({ status: 409 });

    // ASK resumes from the stored user turn, even if another user message has since selected the sibling.
    for (const [name, fields] of Object.entries({
      aiConversations: [
        { name: 'sessionId', type: 'string' },
        { name: 'userId', type: 'integer' },
      ],
      aiMessages: [
        { name: 'sessionId', type: 'string' },
        { name: 'messageId', type: 'integer' },
        { name: 'role', type: 'string' },
        { name: 'workContext', type: 'json' },
      ],
    })) {
      await app.db.collection({ name, fields }).model.sync();
    }
    await app.db.getRepository('aiConversations').create({ values: { sessionId: 'chat', userId: 1 } });
    await app.db.getRepository('aiMessages').create({
      values: [
        { sessionId: 'chat', messageId: 10, role: 'user', workContext: pick },
        { sessionId: 'chat', messageId: 11, role: 'assistant' },
        { sessionId: 'chat', messageId: 12, role: 'user', workContext: [{ type: 'flow-model', uid: 'sibling' }] },
      ],
    });
    const resumed = context('block-designer');
    resumed.action.params.values = { sessionId: 'chat', messageId: 11 };
    await invoke('configure_block', resumed, { ...args, changes: { compact: true }, expected: { compact: false } });
    expect((await flows.findModelById('picked')).stepParams.elasticReportBlockSettings.editReport.compact).toBe(true);
    await expect(invoke('configure_block', resumed, { ...args, blockUid: 'sibling' })).rejects.toMatchObject({
      status: 400,
    });
    resumed.state.currentUser.id = 2;
    await expect(invoke('configure_block', resumed, args)).rejects.toMatchObject({ status: 400 });
    const destination = { pageUid: 'sales', tabUid: 'sales-tab', reportId: report.id };
    await app.db.getRepository('aiMessages').create({
      values: {
        sessionId: 'chat',
        messageId: 14,
        role: 'user',
        workContext: [{ type: REPORT_DESTINATION_CONTEXT, uid: destination.tabUid, content: destination }],
      },
    });
    await app.db.getRepository('aiMessages').create({
      values: { sessionId: 'chat', messageId: 16, role: 'user', workContext: [] },
    });
    resumed.action.params.values = { sessionId: 'chat', messageId: 15 };
    await expect(invoke('add_report_block', resumed, destination)).rejects.toMatchObject({ status: 400 });
    resumed.state.currentUser.id = 1;
    await expect(invoke('add_report_block', resumed, destination)).rejects.toMatchObject({ status: 403 });
    await invoke('save_report', builder, { ...inputs, id: report.id, allowedRoles: ['block-designer'] });
    expect(await invoke('add_report_block', resumed, destination)).toMatchObject({ ...destination, created: false });
    expect((await flows.findModelById('grid')).subModels.items).toHaveLength(3);
    await app.db.getRepository('desktopRoutesUiLayouts').destroy({ filter: { desktopRouteId: tab.get('id') } });
    await expect(invoke('configure_block', designer, args)).rejects.toMatchObject({ status: 403 });
  });
});
