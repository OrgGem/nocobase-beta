/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { Op } from '@nocobase/database';
import type { Context } from '@nocobase/actions';
import type { ToolsOptions } from '@nocobase/ai';
import { z } from 'zod';
import { NS, RESOURCE, TOOLS, SKILLS, OPERATIONS, DECISIONS, array, list, object } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { fault, fieldPath, grantInput, identifier, rowInput, uiInput, uid, workflowInput } from './contracts';
import { installRequestChecks, principal } from './native';
import { BuilderPlans } from './plans';
import { listTabBlocks } from './surfaces';
import { installColumnContinuation } from './column-continuation';
import { installWorkflow } from './workflows';

const descriptions = [
  'Inspect the picked block (Pick block / flow-model) or selected page/tab in this conversation, persisted across follow-up turns. On an empty page/tab (or when includeCollections=true), also lists accessible business collections across data sources; pass collection (and optional dataSource) to inspect full field metadata before composing new blocks.',
  'Plan live UI updates on the picked block or selected page/tab: pass {"field":"status"} or {"fields":["id","status",...]} (with optional "target") to add fields; or pass {"operations":[...]} for compose (create new table, filterForm, createForm, editForm, details, list, gridCard, kanban, calendar, markdown, or iframe blocks on a selected page/tab, with optional multi-column rows layout), addField, removeField, moveField, configure, addAction, removeNode, layout, or bindWorkflow. Always call app_builder_submit with the returned planId to apply immediately on the UI.',
  'Preview an update to existing records by primary key, field conditions, or attached Table filter. Returns frozen target count and a planId.',
  'Preview a disabled native workflow draft or a separate enable operation. Use sourceId for a revision. Ordered nodes use after and branch references. Then submit the plan.',
  'Submit a prepared plan to apply it. UI plans under auto policy apply immediately and refresh the live block or page/tab on screen; pending plans show an approval card. Only done means applied.',
  'Read the current state and verified results of this plan in its original conversation.',
];
const idInput = z.strictObject({ planId: z.string().regex(/^[a-f0-9]{48}$/) });
const tabQueryInput = z.strictObject({ tabUid: uid });
const inspectToolInput = z.strictObject({
  dataSource: identifier
    .optional()
    .describe('Optional data source key (default "main") when inspecting a collection schema.'),
  collection: identifier
    .optional()
    .describe('Optional collection name to inspect its ACL-allowed fields before creating blocks on a page/tab.'),
  includeCollections: z
    .boolean()
    .optional()
    .describe('Set true to list accessible business collections across enabled data sources.'),
});
const uiToolInput = z
  .strictObject({
    field: fieldPath.optional().describe('Single collection field name to add to the picked block or target.'),
    fields: z
      .array(fieldPath)
      .min(1)
      .max(80)
      .optional()
      .describe('Multiple collection field names to add in order to the picked block or target.'),
    target: uid.optional().describe('UID of the target block when editing within a tab.'),
    operations: uiInput.shape.operations
      .optional()
      .describe('Batch of UI changes; may be passed alone or alongside field / fields.'),
  })
  .refine((input) => Boolean(input.field || input.fields?.length || input.operations?.length));
const schemas = [
  inspectToolInput,
  uiToolInput,
  rowInput,
  z.strictObject({ workflow: workflowInput }),
  idInput,
  idInput,
];
const policyInput = z.strictObject({ role: identifier, operation: z.enum(OPERATIONS), mode: z.enum(DECISIONS) });
const adminActions = ['settings', 'savePolicy', 'saveGrant', 'bindAtlas'];
type Handler = (ctx: Context) => Promise<unknown>;
function errorText(ctx: Context, e: unknown) {
  const key =
    e instanceof z.ZodError
      ? 'Invalid builder input'
      : e instanceof Error && 'status' in e
        ? e.message
        : 'Builder action failed';
  return ctx.t(key, { ns: NS });
}
export default class AppBuilderAdvance extends Plugin {
  private cleanupJob: ReturnType<typeof this.app.cronJobManager.addJob> | null = null;
  private readonly stopCleanupJob = () => {
    if (this.cleanupJob) {
      this.app.cronJobManager?.removeJob(this.cleanupJob);
      this.cleanupJob = null;
    }
  };

  async load() {
    const plans = new BuilderPlans(this.app);
    installRequestChecks(this.app);
    installColumnContinuation();
    installWorkflow(this.app);
    let previous: Dict | undefined;
    this.app.on('beforeStart', async () => {
      if (!this.db.hasCollection('aiEmployees')) return;
      const existed = await this.db.getRepository('appBuilderPolicies').count({ filterByTk: 'atlas-binding' });
      if (existed)
        previous = object(
          (await this.db.getRepository('aiEmployees').findOne({ filter: { username: 'atlas' } }))?.get('skillSettings'),
        );
    });
    this.app.on('afterStart', async () => {
      await this.bindAtlas(previous);
      previous = undefined;
    });
    this.stopCleanupJob();
    this.app.on('beforeStop', this.stopCleanupJob);
    this.app.on('beforeReload', this.stopCleanupJob);
    this.app.on('beforeDestroy', this.stopCleanupJob);
    this.cleanupJob = this.app.cronJobManager.addJob({
      cronTime: '0 15 2 * * *',
      onTick: async () => {
        if (!this.cleanupJob || this.db?.closed?.()) return;
        const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60_000);
        await plans.repo.model.destroy({
          where: { appName: this.app.name, expiresAt: { [Op.lt]: cutoff }, updatedAt: { [Op.lt]: cutoff } },
        });
      },
    });
    if (this.app.cronJobManager.started) {
      this.cleanupJob.start();
    }
    const handlers: Record<string, Handler> = {
      view: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'view'),
      confirm: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'confirm'),
      reject: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'reject'),
      blocks: (ctx) => listTabBlocks(this.app, principal(ctx), tabQueryInput.parse(ctx.action.params.values).tabUid),
      settings: async () => ({
        operations: OPERATIONS,
        roles: (await this.db.getRepository('roles').find({ fields: ['name', 'title'] })).map((r) => r.toJSON()),
        policies: (
          await this.db.getRepository('appBuilderPolicies').find({ filter: { operation: { $in: [...OPERATIONS] } } })
        ).map((r) => r.toJSON()),
        grants: (await this.db.getRepository('appBuilderGrants').find()).map((r) => r.get('spec')),
      }),
      savePolicy: async (ctx) => {
        const rule = policyInput.parse(ctx.action.params.values);
        if (!(await this.db.getRepository('roles').count({ filterByTk: rule.role }))) fault('Role unavailable');
        await this.db
          .getRepository('appBuilderPolicies')
          .updateOrCreate({ filterKeys: ['id'], values: { id: rule.role + '/' + rule.operation, ...rule } });
        return rule;
      },
      saveGrant: async (ctx) => {
        const grant = grantInput.parse(ctx.action.params.values);
        if (
          grant.enabled &&
          !(await this.db.getRepository('appBuilderWorkflows').count({ filter: { workflowKey: grant.workflowKey } }))
        )
          fault('Managed workflow required');
        if (
          grant.enabled &&
          !(await this.db.getRepository('rolesUsers').count({ filter: { userId: grant.userId, roleName: grant.role } }))
        )
          fault('Role unavailable');
        await this.db
          .getRepository('appBuilderGrants')
          .updateOrCreate({ filterKeys: ['id'], values: { id: grant.workflowKey, spec: grant } });
        return { workflowKey: grant.workflowKey, enabled: grant.enabled };
      },
      bindAtlas: () => this.bindAtlas(),
    };
    this.app.resourceManager.define({
      name: RESOURCE,
      actions: Object.fromEntries(
        Object.entries(handlers).map(([name, handler]) => [
          name,
          async (ctx: Context, next: () => Promise<void>) => {
            principal(ctx);
            try {
              ctx.body = await handler(ctx);
            } catch (e) {
              const status = Number(object(e).status) || (e instanceof z.ZodError ? 400 : 500);
              ctx.throw(status, errorText(ctx, e));
            }
            await next();
          },
        ]),
      ),
    });
    this.app.acl.allow(RESOURCE, ['view', 'confirm', 'reject', 'blocks'], 'loggedIn');
    this.app.acl.registerSnippet({ name: 'pm.' + this.name, actions: adminActions.map((a) => RESOURCE + ':' + a) });
    const manager = this.app.aiManager?.toolsManager;
    manager?.registerTools(
      TOOLS.map(
        (name, index): ToolsOptions => ({
          scope: 'CUSTOM',
          execution: 'backend',
          defaultPermission: 'ALLOW',
          definition: { name, description: descriptions[index], schema: schemas[index] },
          introduction: { title: '{{t("' + name + '", { ns: "' + NS + '" })}}', about: descriptions[index] },
          invoke: async (ctx, args: Dict) => {
            try {
              const parsed = object(schemas[index].parse(args));
              let input: Dict = parsed;
              if (index === 1) {
                const defaultTarget = typeof parsed.target === 'string' ? { target: parsed.target } : {};
                const combinedOps: Dict[] = [];
                if (typeof parsed.field === 'string') {
                  combinedOps.push({ kind: 'addField', field: parsed.field, ...defaultTarget });
                }
                if (Array.isArray(parsed.fields) && parsed.fields.length > 0) {
                  combinedOps.push({ kind: 'addField', fields: parsed.fields, ...defaultTarget });
                }
                if (Array.isArray(parsed.operations)) {
                  for (const op of list(parsed.operations)) {
                    combinedOps.push(
                      defaultTarget.target &&
                        !op.target &&
                        ['addField', 'removeField', 'moveField', 'configure', 'addAction'].includes(String(op.kind))
                        ? { ...op, ...defaultTarget }
                        : op,
                    );
                  }
                }
                input = { operations: combinedOps };
              }
              const result = await plans.tool(ctx, index, index === 3 ? object(input.workflow) : input);
              return { status: 'success', content: JSON.stringify(result) };
            } catch (e) {
              return { status: 'error', content: errorText(ctx, e) };
            }
          },
        }),
      ),
    );
  }
  async beforeDisable() {
    this.stopCleanupJob();
  }
  async afterDisable() {
    this.stopCleanupJob();
  }
  async remove() {
    this.stopCleanupJob();
  }
  async afterEnable() {
    await this.bindAtlas();
  }
  async install() {
    await this.bindAtlas();
  }
  async bindAtlas(previous?: Dict) {
    if (!this.db.hasCollection('aiEmployees')) return { bound: false };
    const repo = this.db.getRepository('aiEmployees');
    if (!repo) return { bound: false };
    return this.db.sequelize.transaction(async (transaction) => {
      const atlas = await repo.model.findOne({ where: { username: 'atlas' }, transaction, lock: true });
      if (!atlas) return { bound: false };
      const settings = object(atlas.get('skillSettings'));
      const existing = list(previous?.tools ?? settings.tools);
      const skills = array(previous?.skills ?? settings.skills);
      const tools = previous
        ? existing
        : [
            ...existing,
            ...TOOLS.filter((name) => !existing.some((t) => t.name === name)).map((name) => ({ name, autoCall: true })),
          ];
      await atlas.update(
        {
          skillSettings: {
            ...settings,
            ...previous,
            tools,
            skills: previous ? skills : [...new Set([...skills, ...SKILLS])],
          },
        },
        { transaction },
      );
      await this.db
        .getRepository('appBuilderPolicies')
        .firstOrCreate({ filterKeys: ['id'], values: { id: 'atlas-binding' }, transaction });
      return { bound: true, tools: TOOLS.length, skills: SKILLS.length };
    });
  }
}
