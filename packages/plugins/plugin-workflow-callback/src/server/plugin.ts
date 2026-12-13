/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { Instruction, JOB_STATUS } from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { FlowNodeModel, JobModel, Processor } from '@nocobase/plugin-workflow';
import { NS, REGISTER, RESOURCE, WAIT } from '../constants';
import collection from './collection';
import { CallbackConfigError, CallbackService, isCallbackBody, SWEEP_MS } from './service';

class CallbackInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private service: CallbackService,
    private onError: (error: unknown) => void,
  ) {
    super(workflow);
  }

  validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    const hasField = typeof config.referenceField === 'string' && config.referenceField.trim().length > 0;
    const hasValue = config.referenceValue != null && config.referenceValue !== '';
    if (hasField !== hasValue) {
      return { referenceField: this.workflow.app.i18n.t('Invalid reference field or value', { ns: NS }) };
    }
    return null;
  }

  async run(node: FlowNodeModel, previous: JobModel | null, processor: Processor) {
    try {
      if (processor.isInstructionSync(node)) {
        throw new CallbackConfigError('Callback nodes require an asynchronous workflow');
      }
      const parsed = processor.getParsedValue(node.config ?? {}, node.id);
      const config =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      if (node.type === REGISTER) {
        const result = await this.service.register(config, processor.execution.id);
        return { status: JOB_STATUS.RESOLVED, result };
      }
      return await this.service.attach(config.waitId, node, previous, processor, this.onError);
    } catch (error) {
      if (!(error instanceof CallbackConfigError)) throw error;
      return { status: JOB_STATUS.ERROR, result: { message: this.workflow.app.i18n.t(error.message, { ns: NS }) } };
    }
  }
  resume(node: FlowNodeModel, job: JobModel) {
    return this.service.result(job, node.config?.continueOnTimeout === true);
  }
}

export default class CallbackPlugin extends Plugin {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  service: CallbackService;

  private reportError = (error: unknown) => {
    this.log.error('Callback recovery failed', { error });
  };

  async beforeLoad() {
    this.db.collection(collection);
  }

  async load() {
    const workflow = this.app.pm.get<WorkflowPlugin>('workflow');
    this.service = new CallbackService(workflow);
    const instruction = new CallbackInstruction(workflow, this.service, this.reportError);
    workflow.registerInstruction(REGISTER, instruction);
    workflow.registerInstruction(WAIT, instruction);

    // Both headers use the native auth pipeline, including JWT expiry, revocation and role checks.
    this.app.resourceManager.use(
      async (ctx, next) => {
        if (ctx.action.resourceName === RESOURCE) {
          if (ctx.action.actionName !== 'receive') ctx.throw(403);
          const key = ctx.get('X-API-Key');
          if (key && ctx.get('Authorization')) ctx.throw(400, ctx.t('Use one authentication header', { ns: NS }));
          if (key) ctx.req.headers.authorization = 'Bearer ' + key;
          if (!/^Bearer\s+\S+$/i.test(ctx.get('Authorization'))) ctx.throw(401);
        }
        await next();
      },
      { before: 'auth' },
    );
    this.app.acl.registerSnippet({ name: 'pm.' + NS + '.receive', actions: [RESOURCE + ':receive'] });
    this.app.resourceManager.define({
      name: RESOURCE,
      only: ['receive'],
      actions: {
        receive: async (ctx, next) => {
          if (ctx.method !== 'POST') ctx.throw(405);
          const userId = ctx.state.currentUser?.id;
          if (userId == null) ctx.throw(401);
          if (!ctx.is('application/json')) ctx.throw(415);
          const body: unknown = ctx.request.body;
          if (!isCallbackBody(body)) return ctx.throw(400, ctx.t('A JSON object or array is required', { ns: NS }));
          if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024) ctx.throw(413);
          const pathId = ctx.path.match(/\/workflowCallbacks:receive\/([^/]+)\/?$/)?.[1];
          if (!pathId) ctx.throw(404);
          const status = await this.service.receive(pathId, String(userId), body, this.reportError);
          if (status >= 400) ctx.throw(status);
          ctx.body = { accepted: true, duplicate: status === 200 };
          ctx.status = status;
          await next();
        },
      },
    });
    this.app.on('afterStart', this.start);
    (this.stop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener('beforeStop', this.stop);
    this.app.on('beforeDestroy', this.stop);
  }

  private tick = () => {
    if (!this.running) {
      this.running = this.service
        .recover(this.reportError)
        .catch(this.reportError)
        .finally(() => {
          this.running = undefined;
        });
    }
  };

  private start = () => {
    if (this.timer) return;
    this.timer = setInterval(this.tick, SWEEP_MS);
    this.timer.unref();
    this.tick();
  };

  private stop = async () => {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  };
}
