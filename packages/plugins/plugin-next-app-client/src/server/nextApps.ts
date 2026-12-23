// SPDX-License-Identifier: Apache-2.0

import type { Model, Transaction } from '@nocobase/database';
import type { ResourcerContext } from '@nocobase/resourcer';
import type { Application } from '@nocobase/server';
import {
  isNextAppUid,
  isValidAppSlug,
  NEXT_APP_ACL_SNIPPET,
  NEXT_APP_LAYOUT_TYPES,
  NEXT_APP_UID_PREFIX,
  toAppLayoutNames,
} from '../shared/nextApp';

const NAMESPACE = 'plugin-next-app-client';
const UI_LAYOUT_WRITE_HANDLER_TAG = 'plugin-ui-layout:desktop-route-write-layout';
const TITLE_MAX_LENGTH = 255;

type Next = () => Promise<void>;
type Values = Record<string, unknown>;

function fail(ctx: ResourcerContext, message: string, status = 400): never {
  return ctx.throw(status, ctx.t(message, { ns: NAMESPACE })) as never;
}

function getValues(ctx: ResourcerContext): Values {
  const values: unknown = ctx.action?.params.values;
  return values && typeof values === 'object' && !Array.isArray(values) ? (values as Values) : {};
}

function getLayoutRepository(ctx: ResourcerContext) {
  if (!ctx.db.getCollection('uiLayouts')) {
    fail(ctx, 'The UI layout plugin must be enabled');
  }
  return ctx.db.getRepository('uiLayouts');
}

function parseTitle(ctx: ResourcerContext, value: unknown) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > TITLE_MAX_LENGTH) {
    fail(ctx, 'Please input app title');
  }
  return title;
}

function parseEnabled(ctx: ResourcerContext, value: unknown) {
  if (typeof value !== 'boolean') {
    fail(ctx, 'Enabled must be true or false');
  }
  return value;
}

function toApp(layout: Model) {
  const uid = String(layout.get('uid'));
  return {
    uid,
    slug: uid.slice(NEXT_APP_UID_PREFIX.length),
    title: layout.get('title'),
    layoutType: layout.get('layoutType'),
    routePath: layout.get('routePath'),
    enabled: !!layout.get('enabled'),
  };
}

async function findApp(ctx: ResourcerContext, transaction?: Transaction) {
  const uid = ctx.action?.params.filterByTk;
  if (!isNextAppUid(uid)) {
    fail(ctx, 'App not found', 404);
  }
  const layout = await getLayoutRepository(ctx).findOne({ filterByTk: uid, transaction });
  if (!layout) {
    fail(ctx, 'App not found', 404);
  }
  return { uid, layout: layout as Model };
}

async function listApps(ctx: ResourcerContext, next: Next) {
  const layouts: Model[] = await getLayoutRepository(ctx).find({ sort: ['uid'] });
  ctx.body = layouts.filter((layout) => isNextAppUid(layout.get('uid'))).map(toApp);
  await next();
}

async function createApp(ctx: ResourcerContext, next: Next) {
  const { slug, title, layoutType = 'desktop', enabled = true } = getValues(ctx);
  if (!isValidAppSlug(slug)) {
    fail(ctx, 'Invalid app path');
  }
  if (!NEXT_APP_LAYOUT_TYPES.some((type) => type === layoutType)) {
    fail(ctx, 'Invalid layout type');
  }
  const repository = getLayoutRepository(ctx);
  const names = toAppLayoutNames(slug);
  const existing = await repository.findOne({
    filter: { $or: [{ uid: names.uid }, { routeName: names.routeName }, { routePath: names.routePath }] },
  });
  if (existing) {
    fail(ctx, 'This app path is already in use');
  }
  const layout: Model = await repository.create({
    values: {
      ...names,
      title: parseTitle(ctx, title),
      layoutType,
      enabled: parseEnabled(ctx, enabled),
      authCheck: true,
    },
  });
  ctx.body = toApp(layout);
  await next();
}

/** Only the title and the enabled flag can change: path and layout type are part of the saved routes. */
async function updateApp(ctx: ResourcerContext, next: Next) {
  const { uid } = await findApp(ctx);
  const input = getValues(ctx);
  const values: Values = {};
  if (input.title !== undefined) {
    values.title = parseTitle(ctx, input.title);
  }
  if (input.enabled !== undefined) {
    values.enabled = parseEnabled(ctx, input.enabled);
  }
  if (Object.keys(values).length) {
    await ctx.db.getRepository('uiLayouts').update({ filterByTk: uid, values });
  }
  ctx.body = toApp((await ctx.db.getRepository('uiLayouts').findOne({ filterByTk: uid })) as Model);
  await next();
}

/**
 * Routes that belong to this app only, plus everything below them. Descendants are followed by parent rather than by
 * layout link, so tabs that were saved against the admin layout by mistake are removed with their page.
 */
async function collectAppRouteIds(ctx: ResourcerContext, uid: string, transaction: Transaction) {
  const repository = ctx.db.getRepository('desktopRoutes');
  const routes: Model[] = await repository.find({
    filter: { 'uiLayouts.uid': uid },
    appends: ['uiLayouts'],
    transaction,
  });
  const ids = new Set<string>(
    routes
      .filter((route) => (route.get('uiLayouts') as Model[]).every((layout) => layout.get('uid') === uid))
      .map((route) => String(route.get('id'))),
  );

  let parentIds = Array.from(ids);
  while (parentIds.length) {
    const children: Model[] = await repository.find({
      fields: ['id'],
      filter: { parentId: { $in: parentIds } },
      transaction,
    });
    parentIds = children.map((child) => String(child.get('id'))).filter((id) => !ids.has(id));
    parentIds.forEach((id) => ids.add(id));
  }

  return Array.from(ids);
}

async function destroyApp(ctx: ResourcerContext, next: Next) {
  await ctx.db.sequelize.transaction(async (transaction) => {
    const { uid } = await findApp(ctx, transaction);
    const routeIds = await collectAppRouteIds(ctx, uid, transaction);
    if (routeIds.length) {
      // The client plugin's beforeDestroy hook removes the flow models of every destroyed route.
      await ctx.db.getRepository('desktopRoutes').destroy({ filterByTk: routeIds, transaction });
    }
    await ctx.db.getRepository('uiLayouts').destroy({ filterByTk: uid, transaction });
  });
  ctx.body = { success: true };
  await next();
}

/**
 * Core saves a new page tab with `desktopRoutes:updateOrCreate` and no `layout` param on desktop layouts, so the UI
 * layout plugin links the tab to the admin layout and it disappears from the app. Take the layout from the parent page.
 */
async function scopeNewTabToApp(ctx: ResourcerContext, next: Next) {
  const parentId = getValues(ctx).parentId;
  if (ctx.action?.params.layout === undefined && parentId && ctx.db.getCollection('uiLayouts')) {
    const parent: Model | null = await ctx.db
      .getRepository('desktopRoutes')
      .findOne({ filterByTk: String(parentId), appends: ['uiLayouts'] });
    const layouts = (parent?.get('uiLayouts') as Model[] | undefined) ?? [];
    const appLayout = layouts.find((layout) => isNextAppUid(layout.get('uid')));
    if (appLayout) {
      ctx.action.mergeParams({ layout: appLayout.get('uid') });
    }
  }
  await next();
}

export function registerNextApps(app: Application) {
  app.resourceManager.define({
    name: 'nextApps',
    actions: { list: listApps, create: createApp, update: updateApp, destroy: destroyApp },
  });
  app.resourceManager.registerPreActionHandler('desktopRoutes:updateOrCreate', scopeNewTabToApp, {
    before: UI_LAYOUT_WRITE_HANDLER_TAG,
  });
  app.acl.registerSnippet({ name: NEXT_APP_ACL_SNIPPET, actions: ['nextApps:*'] });
}
