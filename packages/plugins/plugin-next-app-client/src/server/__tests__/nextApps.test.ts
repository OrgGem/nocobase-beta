// SPDX-License-Identifier: Apache-2.0

import type { Model, BelongsToManyRepository } from '@nocobase/database';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import PluginNextAppServer from '../plugin';

const ADMIN_LAYOUT = 'admin-layout-model';

describe('nextApps resource', () => {
  let app: MockServer;

  beforeEach(async () => {
    app = await createMockServer({
      registerActions: true,
      acl: true,
      plugins: [
        'error-handler',
        'users',
        'auth',
        'client',
        'field-sort',
        'acl',
        'ui-schema-storage',
        'system-settings',
        'data-source-main',
        'data-source-manager',
        'flow-engine',
        'ui-layout',
        PluginNextAppServer,
      ],
    });
  });

  afterEach(async () => {
    await app?.destroy();
  });

  async function rootAgent() {
    const user = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(user);
  }

  async function agentWithSnippets(name: string, snippets: string[]) {
    await app.db.getRepository('roles').create({ values: { name, snippets } });
    const user = await app.db.getRepository('users').create({ values: { roles: [name] } });
    return app.agent().login(user);
  }

  async function createApp(slug: string) {
    const response = await (await rootAgent()).resource('nextApps').create({ values: { slug, title: slug } });
    expect(response.status).toBe(200);
    return response.body.data as { uid: string; routePath: string };
  }

  async function createRoute(layout: string, values: Record<string, unknown>) {
    const response = await (await rootAgent()).resource('desktopRoutes').create({ layout, values });
    expect(response.status).toBe(200);
    return response.body.data as { id: number };
  }

  async function layoutsOf(routeId: number) {
    const route = await app.db.getRepository('desktopRoutes').findOne({ filterByTk: routeId, appends: ['uiLayouts'] });
    return ((route?.get('uiLayouts') as Model[]) ?? []).map((layout) => layout.get('uid'));
  }

  function upsertTab(agent: Awaited<ReturnType<typeof rootAgent>>, parentId: number, schemaUid: string) {
    return agent.resource('desktopRoutes').updateOrCreate({
      filterKeys: ['schemaUid'],
      values: { type: 'tabs', parentId, schemaUid },
    });
  }

  it('is only available to roles holding the plugin snippet', async () => {
    const denied = await agentWithSnippets('plain', []);
    expect((await denied.resource('nextApps').list()).status).toBe(403);
    expect((await denied.resource('nextApps').create({ values: { slug: 'a', title: 'A' } })).status).toBe(403);

    const manager = await agentWithSnippets('app-manager', ['pm.plugin-next-app-client']);
    expect((await manager.resource('nextApps').create({ values: { slug: 'sales', title: 'Sales' } })).status).toBe(200);
    const list = await manager.resource('nextApps').list();
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([
      {
        uid: 'next-app-sales',
        slug: 'sales',
        title: 'Sales',
        layoutType: 'desktop',
        routePath: '/hub/sales',
        enabled: true,
      },
    ]);
  });

  it('keeps the 1.x collections but no longer exposes them to logged-in users', async () => {
    expect(app.db.getCollection('nextAppConfig')).toBeTruthy();
    expect(app.db.getCollection('nextAppRoutes')).toBeTruthy();

    const agent = await agentWithSnippets('plain', []);
    expect((await agent.resource('nextAppConfig').list()).status).toBe(403);
    expect((await agent.resource('nextAppRoutes').list()).status).toBe(403);
  });

  it('registers each app as an enabled, authenticated UI layout', async () => {
    await createApp('sales');
    const layout = await app.db.getRepository('uiLayouts').findOne({ filterByTk: 'next-app-sales' });
    expect(layout?.toJSON()).toMatchObject({
      routeName: 'hub-sales',
      routePath: '/hub/sales',
      layoutType: 'desktop',
      authCheck: true,
      enabled: true,
    });
  });

  it('rejects invalid input and duplicated paths', async () => {
    const agent = await rootAgent();
    await createApp('sales');
    for (const values of [
      { slug: 'Sales App', title: 'x' },
      { slug: 'admin', title: 'x' },
      { slug: 'sales', title: 'x' },
      { slug: 'other', title: '  ' },
      { slug: 'other', title: 'x', layoutType: 'tablet' },
    ]) {
      expect((await agent.resource('nextApps').create({ values })).status).toBe(400);
    }
    expect(await app.db.getRepository('uiLayouts').count({ filter: { uid: 'next-app-other' } })).toBe(0);
  });

  it('updates the title and enabled flag but never the path', async () => {
    const agent = await rootAgent();
    await createApp('sales');
    const response = await agent.resource('nextApps').update({
      filterByTk: 'next-app-sales',
      values: { title: 'Renamed', enabled: false, slug: 'moved', routePath: '/moved' },
    });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ title: 'Renamed', enabled: false, routePath: '/hub/sales' });
  });

  it('never touches layouts it does not own', async () => {
    const agent = await rootAgent();
    expect((await agent.resource('nextApps').update({ filterByTk: ADMIN_LAYOUT, values: { title: 'x' } })).status).toBe(
      404,
    );
    expect((await agent.resource('nextApps').destroy({ filterByTk: ADMIN_LAYOUT })).status).toBe(404);
    expect(await app.db.getRepository('uiLayouts').count({ filter: { uid: ADMIN_LAYOUT } })).toBe(1);
  });

  it('links a tab saved without a layout param to the app of its page', async () => {
    const agent = await rootAgent();
    await createApp('sales');
    const appPage = await createRoute('next-app-sales', { type: 'flowPage', title: 'Orders', schemaUid: 'app-page' });
    const adminPage = await createRoute(ADMIN_LAYOUT, { type: 'flowPage', title: 'Home', schemaUid: 'admin-page' });

    const appTab = await upsertTab(agent, appPage.id, 'app-tab');
    const adminTab = await upsertTab(agent, adminPage.id, 'admin-tab');
    expect(appTab.status).toBe(200);
    expect(adminTab.status).toBe(200);

    const repository = app.db.getRepository('desktopRoutes');
    const savedAppTab = await repository.findOne({ filter: { schemaUid: 'app-tab' } });
    const savedAdminTab = await repository.findOne({ filter: { schemaUid: 'admin-tab' } });
    expect(await layoutsOf(savedAppTab?.get('id') as number)).toEqual(['next-app-sales']);
    expect(await layoutsOf(savedAdminTab?.get('id') as number)).toEqual([ADMIN_LAYOUT]);
  });

  it('removes the app with its routes and their flow models, keeping shared routes', async () => {
    const agent = await rootAgent();
    await createApp('sales');
    await createApp('support');
    const group = await createRoute('next-app-sales', { type: 'group', title: 'Group', schemaUid: 'sales-group' });
    const page = await createRoute('next-app-sales', {
      type: 'flowPage',
      title: 'Orders',
      schemaUid: 'sales-page',
      parentId: group.id,
    });
    const misfiledTab = await createRoute(ADMIN_LAYOUT, { type: 'tabs', schemaUid: 'sales-tab', parentId: page.id });
    const shared = await createRoute('next-app-sales', { type: 'flowPage', title: 'Shared', schemaUid: 'shared-page' });
    await app.db
      .getRepository<BelongsToManyRepository>('desktopRoutes.uiLayouts', shared.id)
      .add({ tk: [ADMIN_LAYOUT] });
    const other = await createRoute('next-app-support', { type: 'flowPage', title: 'Tickets', schemaUid: 'tickets' });

    const response = await agent.resource('nextApps').destroy({ filterByTk: 'next-app-sales' });
    expect(response.status).toBe(200);

    const routes = app.db.getRepository('desktopRoutes');
    for (const id of [group.id, page.id, misfiledTab.id]) {
      expect(await routes.count({ filter: { id } })).toBe(0);
    }
    expect(await layoutsOf(shared.id)).toEqual([ADMIN_LAYOUT]);
    expect(await layoutsOf(other.id)).toEqual(['next-app-support']);

    const flowModels = app.db.getRepository('flowModels');
    expect(await flowModels.count({ filter: { uid: ['sales-group', 'sales-page', 'sales-tab'] } })).toBe(0);
    expect(await flowModels.count({ filter: { uid: ['shared-page', 'tickets'] } })).toBe(2);
    expect(await app.db.getRepository('uiLayouts').count({ filter: { uid: 'next-app-sales' } })).toBe(0);
  });
});
