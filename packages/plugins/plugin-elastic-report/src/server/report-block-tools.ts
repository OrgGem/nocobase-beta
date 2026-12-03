/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { type Repository, Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { BLOCK_ADDED_EVENT, BLOCK_SETTINGS_EVENT, PLUGIN_NAME, REPORT_DESTINATION_CONTEXT } from '../shared/constants';
import { assertAuthenticated, canAccessReport, getEffectiveRoles } from './acl-guard';
import type { ElasticReportToolDefinition } from './mcp/ElasticReportToolCatalog';
import { type ElasticReportService, extractCurrentUserId } from './services/ElasticReportService';

type Fields = Record<string, unknown>;
type FlowRepository = Repository & {
  patch: (model: Fields, options: { transaction: Transaction }) => Promise<void>;
  ensureRouteContent: (
    slot: { parentId: string; subKey: 'grid'; use: string },
    options: { transaction: Transaction },
  ) => Promise<string>;
  upsertModel: (model: Fields, options: { transaction: Transaction }) => Promise<string>;
  findModelById: (
    uid: string,
    options: { transaction: Transaction },
  ) => Promise<{
    uid: string;
    use?: string;
    subModels?: {
      items?: Array<{
        uid: string;
        use?: string;
        props?: Fields;
        stepParams?: { elasticReportBlockSettings?: { editReport?: Fields } };
      }>;
    };
  } | null>;
};

const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(ctx: Partial<Context>, status: number, key: string): never {
  throw Object.assign(new Error(ctx.t?.(key, { ns: PLUGIN_NAME }) ?? key), { status });
}

const defaults = { reportId: null, showToolbar: true, compact: false, subscribeDashboardFilters: true, syncGroup: '' };
const propertySchemas = {
  reportId: { type: ['number', 'string'] },
  showToolbar: { type: 'boolean' },
  compact: { type: 'boolean' },
  subscribeDashboardFilters: { type: 'boolean' },
  syncGroup: { type: 'string' },
};

function isReportId(value: unknown): value is string | number {
  return (typeof value === 'string' && !!value.trim()) || (typeof value === 'number' && Number.isSafeInteger(value));
}

function validField(key: string, value: unknown, expected: boolean) {
  if (key === 'reportId') {
    return (expected && value === null) || isReportId(value);
  }
  if (key === 'syncGroup') return typeof value === 'string';
  return Object.hasOwn(defaults, key) && typeof value === 'boolean';
}

function sameSetting(key: string, left: unknown, right: unknown) {
  if (key === 'reportId' && left != null && right != null) return String(left) === String(right);
  return left === right;
}

function readPatch(ctx: Partial<Context>, { changes, expected }: Fields) {
  if (!isObject(changes) || !isObject(expected)) fail(ctx, 400, 'Invalid block changes');
  const keys = Object.keys(changes);
  if (!keys.length || keys.length !== Object.keys(expected).length) fail(ctx, 400, 'Invalid block changes');
  for (const key of keys) {
    if (
      !Object.hasOwn(expected, key) ||
      !validField(key, changes[key], false) ||
      !validField(key, expected[key], true)
    ) {
      fail(ctx, 400, 'Invalid block changes');
    }
  }
  return { changes, expected };
}

async function selectedContext(app: Application, ctx: Partial<Context>, type: string) {
  const values = ctx.action?.params?.values;
  let items: unknown;
  if (Array.isArray(values?.messages)) {
    const userMessage = values.messages.find((item: unknown) => isObject(item) && item.role === 'user');
    items = userMessage?.workContext;
  } else if (typeof values?.sessionId === 'string') {
    // ASK resumes in a fresh request. Resolve the user turn for this decision inside its owner's conversation.
    const sessionId = values.sessionId;
    const owned = await app.db.getRepository('aiConversations').count({
      filter: { sessionId, userId: extractCurrentUserId(ctx) },
    });
    if (owned) {
      const message = await app.db.getRepository('aiMessages').findOne({
        filter: { sessionId, role: 'user', ...(values.messageId ? { messageId: { $lte: values.messageId } } : {}) },
        fields: ['workContext'],
        sort: ['-messageId'],
      });
      items = message?.get('workContext');
    }
  }
  const selected = Array.isArray(items)
    ? items.filter((item): item is Fields => isObject(item) && item.type === type)
    : [];
  return selected.length === 1 ? selected[0] : undefined;
}

async function resolvePage(
  app: Application,
  ctx: Partial<Context>,
  uid: string,
  write: boolean,
  transaction: Transaction,
) {
  const paths = await app.db.getRepository('flowModelTreePath').find({
    filter: { descendant: uid },
    sort: ['depth'],
    fields: ['ancestor'],
    transaction,
  });
  const ancestors = [...new Set([uid, ...paths.map((path) => path.get('ancestor') as string)])];
  const routes = app.db.getRepository('desktopRoutes');
  const anchors = await routes.find({
    filter: { schemaUid: { $in: ancestors }, type: { $in: ['flowPage', 'tabs'] } },
    transaction,
  });
  const anchor = ancestors.map((id) => anchors.find((route) => route.get('schemaUid') === id)).find(Boolean);
  const page =
    anchor?.get('type') === 'tabs'
      ? await routes.findOne({ filter: { id: anchor.get('parentId'), type: 'flowPage' }, transaction })
      : anchor;
  if (!page || !anchor) fail(ctx, 403, 'Block page unavailable');
  const roles = getEffectiveRoles(ctx);
  const routeIds = new Set([page.get('id'), anchor.get('id')].map(String));
  if (app.db.hasCollection('uiLayouts')) {
    // A route is visible only inside an enabled layout. The layout plugin also checks the parent menu chain.
    let parentId = page.get('parentId');
    while (parentId != null && !roles.includes('root')) {
      if (routeIds.has(String(parentId))) fail(ctx, 403, 'Block page unavailable');
      routeIds.add(String(parentId));
      const parent = await routes.findOne({ filterByTk: parentId, fields: ['parentId'], transaction });
      if (!parent) fail(ctx, 403, 'Block page unavailable');
      parentId = parent.get('parentId');
    }
    const enabled = await app.db
      .getRepository('uiLayouts')
      .find({ filter: { enabled: true }, fields: ['uid'], transaction });
    const assignments = await app.db.getRepository('desktopRoutesUiLayouts').find({
      filter: {
        desktopRouteId: { $in: [...routeIds] },
        uiLayoutUid: { $in: enabled.map((layout) => layout.get('uid')) },
      },
      transaction,
    });
    const inCommonLayout = enabled.some(
      (layout) => assignments.filter((link) => link.get('uiLayoutUid') === layout.get('uid')).length === routeIds.size,
    );
    if (!inCommonLayout) fail(ctx, 403, 'Block page unavailable');
  }
  if (!roles.includes('root')) {
    const grants = await app.db.getRepository('rolesDesktopRoutes').find({
      filter: { roleName: { $in: roles }, desktopRouteId: { $in: [...routeIds] } },
      transaction,
    });
    for (const grant of grants) routeIds.delete(String(grant.get('desktopRouteId')));
    if (routeIds.size) fail(ctx, 403, 'Block page unavailable');
  }
  const acl = app.acl.can({ roles, resource: 'flowModels', action: 'save' });
  const canSave = !!acl && !Object.keys(acl.params ?? {}).length;
  const shared =
    app.db.hasCollection('flowModelTemplates') &&
    (await app.db.getRepository('flowModelTemplates').count({
      filter: { targetUid: { $in: ancestors } },
      transaction,
    }));
  const canConfigure = canSave && !shared;
  if (write && !canConfigure) fail(ctx, 403, 'Block editing unavailable');
  return { pageUid: String(page.get('schemaUid')), canConfigure };
}

export function createReportBlockTools(app: Application, reports: ElasticReportService): ElasticReportToolDefinition[] {
  async function requirePublishedReport(id: string | number, ctx: Partial<Context>, transaction: Transaction) {
    const report = await reports.findReport(id, transaction);
    if (!report?.published || !report.dataView || !canAccessReport(app, ctx, report, report.dataView))
      fail(ctx, 403, 'Report unavailable for this block');
    return report;
  }

  async function addBlock({ pageUid, tabUid, reportId }: Fields, ctx: Partial<Context>) {
    assertAuthenticated(ctx);
    const attachment = await selectedContext(app, ctx, REPORT_DESTINATION_CONTEXT);
    const selected = attachment?.content;
    if (
      !isObject(selected) ||
      typeof pageUid !== 'string' ||
      !pageUid ||
      typeof tabUid !== 'string' ||
      !tabUid ||
      attachment.uid !== tabUid ||
      !isReportId(reportId) ||
      selected.pageUid !== pageUid ||
      selected.tabUid !== tabUid ||
      !sameSetting('reportId', selected.reportId, reportId)
    ) {
      fail(ctx, 400, 'Select report block destination');
    }
    const options =
      app.db.sequelize.getDialect() === 'sqlite'
        ? { type: Transaction.TYPES.IMMEDIATE }
        : { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED };
    return app.db.sequelize.transaction(options, async (transaction) => {
      // Serialize retries for this tab, including its first write when there is no grid to lock yet.
      const route = await app.db.getRepository('desktopRoutes').model.findOne({
        where: { schemaUid: tabUid, type: 'tabs' },
        transaction,
        lock: true,
      });
      if (!route) fail(ctx, 403, 'Block page unavailable');
      const page = await resolvePage(app, ctx, tabUid, true, transaction);
      if (page.pageUid !== pageUid) fail(ctx, 403, 'Block page unavailable');
      const report = await requirePublishedReport(reportId, ctx, transaction);
      const repo = app.db.getRepository<FlowRepository>('flowModels');
      const anchor = await repo.model.findByPk(tabUid, { transaction, lock: true });
      if (!anchor) await repo.upsertModel({ uid: tabUid, use: 'RootPageTabModel' }, { transaction });
      const gridUid = await repo.ensureRouteContent(
        { parentId: tabUid, subKey: 'grid', use: 'BlockGridModel' },
        { transaction },
      );
      const grid = await repo.findModelById(gridUid, { transaction });
      if (grid?.use !== 'BlockGridModel') fail(ctx, 403, 'Block page unavailable');
      await resolvePage(app, ctx, gridUid, true, transaction);
      const existing = grid.subModels?.items?.find(
        (item) =>
          item.use === 'ElasticReportBlockModel' &&
          sameSetting(
            'reportId',
            item.stepParams?.elasticReportBlockSettings?.editReport?.reportId ?? item.props?.reportId,
            report.id,
          ),
      );
      const target = { pageUid, tabUid, gridUid, reportId: report.id };
      if (existing) return { ...target, blockUid: existing.uid, created: false };
      // GridModel places new items at the end in both legacy row layouts and nested v2 layouts.
      const blockUid = await repo.upsertModel(
        {
          parentId: gridUid,
          subKey: 'items',
          subType: 'array',
          use: 'ElasticReportBlockModel',
          stepParams: { elasticReportBlockSettings: { editReport: { reportId: report.id } } },
        },
        { transaction },
      );
      transaction.afterCommit(() => {
        app.emit('ws:sendToUser', {
          userId: extractCurrentUserId(ctx),
          message: { type: BLOCK_ADDED_EVENT, payload: { gridUid, blockUid } },
        });
      });
      return { ...target, blockUid, created: true };
    });
  }
  async function run(args: Fields, ctx: Partial<Context>, write: boolean) {
    assertAuthenticated(ctx);
    const uid = args.blockUid;
    if (typeof uid !== 'string' || !uid.trim()) fail(ctx, 400, 'Pick one Elastic Report block');
    if ((await selectedContext(app, ctx, 'flow-model'))?.uid !== uid) fail(ctx, 400, 'Pick one Elastic Report block');
    const patch = write ? readPatch(ctx, args) : undefined;
    const transactionOptions =
      write && app.db.sequelize.getDialect() === 'sqlite' ? { type: Transaction.TYPES.IMMEDIATE } : {};
    return app.db.sequelize.transaction(transactionOptions, async (transaction) => {
      const repo = app.db.getRepository<FlowRepository>('flowModels');
      const row = await repo.model.findByPk(uid, { transaction, lock: write });
      const raw = row?.get('options');
      const options: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!isObject(options) || options.use !== 'ElasticReportBlockModel') fail(ctx, 404, 'Block page unavailable');
      const page = await resolvePage(app, ctx, uid, write, transaction);
      if ((write || args.pageUid !== undefined) && args.pageUid !== page.pageUid)
        fail(ctx, 403, 'Block page unavailable');
      const steps = isObject(options.stepParams) ? options.stepParams : {};
      const flow = isObject(steps.elasticReportBlockSettings) ? steps.elasticReportBlockSettings : {};
      const edit = isObject(flow.editReport) ? flow.editReport : {};
      const stored = { ...(isObject(options.props) ? options.props : {}), ...edit };
      const settings: Fields = {};
      for (const [key, fallback] of Object.entries(defaults)) settings[key] = stored[key] ?? fallback;
      if (patch) {
        const { changes, expected } = patch;
        if (typeof changes.reportId === 'number' || typeof changes.reportId === 'string') {
          await requirePublishedReport(changes.reportId, ctx, transaction);
        }
        const pending = Object.keys(changes).filter((key) => !sameSetting(key, settings[key], changes[key]));
        if (pending.some((key) => !sameSetting(key, settings[key], expected[key])))
          fail(ctx, 409, 'Block settings changed');
        if (pending.length) {
          const legacyProps = Object.fromEntries(
            Object.keys(defaults)
              .filter((key) => stored[key] != null && !Object.hasOwn(edit, key))
              .map((key) => [key, stored[key]]),
          );
          await repo.patch(
            {
              uid,
              stepParams: {
                ...steps,
                elasticReportBlockSettings: { ...flow, editReport: { ...legacyProps, ...edit, ...changes } },
              },
            },
            { transaction },
          );
        }
        transaction.afterCommit(() => {
          app.emit('ws:sendToUser', {
            userId: extractCurrentUserId(ctx),
            message: { type: BLOCK_SETTINGS_EVENT, payload: { blockUid: uid, changes } },
          });
        });
        return { blockUid: uid, ...page, changes };
      }
      let reportTitle: string | undefined;
      if (typeof settings.reportId === 'number' || typeof settings.reportId === 'string') {
        const report = await reports.findReport(settings.reportId, transaction);
        if (report?.dataView && canAccessReport(app, ctx, report, report.dataView)) reportTitle = report.title;
        if (reportTitle === undefined) settings.reportId = null;
      }
      return { blockUid: uid, ...page, settings, reportTitle };
    });
  }
  const target = { blockUid: { type: 'string' }, pageUid: { type: 'string' } };
  return [
    {
      name: 'es_add_report_block',
      title: PLUGIN_NAME + ':Add report block',
      description:
        'Append the published report selected in Report block destination to the selected page and tab. Reuse an existing block for that report in the same grid. Supply the exact IDs from the attached destination.',
      defaultPermission: 'ASK',
      inputSchema: {
        type: 'object',
        required: ['pageUid', 'tabUid', 'reportId'],
        additionalProperties: false,
        properties: {
          pageUid: { type: 'string' },
          tabUid: { type: 'string' },
          reportId: propertySchemas.reportId,
        },
      },
      execute: (args, ctx = {}) => addBlock(args, ctx),
    },
    {
      name: 'es_describe_block',
      title: PLUGIN_NAME + ':Inspect selected Elastic Report block',
      description: 'Read display settings and the page UID of the Elastic Report block attached with Pick block.',
      defaultPermission: 'ALLOW',
      inputSchema: { type: 'object', required: ['blockUid'], properties: target, additionalProperties: false },
      execute: (args, ctx = {}) => run(args, ctx, false),
    },
    {
      name: 'es_configure_block',
      title: PLUGIN_NAME + ':Configure selected Elastic Report block',
      description:
        'Update only the picked instance. Supply the page UID and previous values from es_describe_block. Use null as the previous reportId for an unbound block.',
      defaultPermission: 'ASK',
      inputSchema: {
        type: 'object',
        required: ['blockUid', 'pageUid', 'expected', 'changes'],
        additionalProperties: false,
        properties: {
          ...target,
          changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: propertySchemas },
          expected: {
            type: 'object',
            minProperties: 1,
            additionalProperties: false,
            properties: { ...propertySchemas, reportId: { type: ['number', 'string', 'null'] } },
          },
        },
      },
      execute: (args, ctx = {}) => run(args, ctx, true),
    },
  ];
}
