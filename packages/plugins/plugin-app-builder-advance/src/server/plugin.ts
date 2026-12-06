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
import { fault, grantInput, identifier, rowInput, uiInput, uid, workflowInput } from './contracts';
import { installRequestChecks, principal } from './native';
import { BuilderPlans } from './plans';
import { installColumnContinuation } from './column-continuation';
import { installWorkflow } from './workflows';

const descriptions = [
  'Inspect the selected block or the most recent tab in this conversation, including on follow-up turns. Returns model UIDs, titles, fields, columns and the tab’s tableOrder in layout order.',
  'Add a column to an existing Table by passing just {"field":"status","target":"<inspected Table UID>"} with the actual field name and UID. For other UI changes pass operations. Then submit the returned planId.',
  'Preview an update to existing records by primary key, field conditions, or attached Table filter. Returns frozen target count and a planId.',
  'Preview a disabled native workflow draft or a separate enable operation. Use sourceId for a revision. Ordered nodes use after and branch references. Then submit the plan.',
  'Submit a prepared plan. A pending plan requires the person in this chat to approve its card. Only done means applied. Report partial results.',
  'Read the current state and verified results of this plan in its original conversation.',
];
const idInput = z.strictObject({ planId: z.string().regex(/^[a-f0-9]{48}$/) });
const uiToolInput = z
  .strictObject({
    field: identifier.optional().describe('Existing collection field name to display as a Table column.'),
    target: uid.optional().describe('UID of the chosen Table when adding a column from a tab.'),
    operations: uiInput.shape.operations.optional().describe('Batch of UI changes. Omit when using field.'),
  })
  .refine((input) => (input.field ? !input.operations : !!input.operations && !input.target));
const schemas = [
  z.strictObject({}),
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
    this.app.cronJobManager.addJob({
      cronTime: '0 15 2 * * *',
      onTick: async () => {
        const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60_000);
        await plans.repo.model.destroy({
          where: { appName: this.app.name, expiresAt: { [Op.lt]: cutoff }, updatedAt: { [Op.lt]: cutoff } },
        });
      },
    });
    const handlers: Record<string, Handler> = {
      view: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'view'),
      confirm: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'confirm'),
      reject: (ctx) => plans.act(ctx, idInput.parse(ctx.action.params.values).planId, 'reject'),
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
    this.app.acl.allow(RESOURCE, ['view', 'confirm', 'reject'], 'loggedIn');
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
              const input: Dict =
                index === 1 && parsed.field
                  ? { operations: [{ kind: 'addField', field: parsed.field, target: parsed.target }] }
                  : parsed;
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
