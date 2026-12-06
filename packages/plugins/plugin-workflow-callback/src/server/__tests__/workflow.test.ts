/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import request from 'supertest';
import { expect, vi } from 'vitest';
import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { ExecutionModel, WorkflowModel, JobModel } from '@nocobase/plugin-workflow';
import APIKeys from '@nocobase/plugin-api-keys';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import CallbackPlugin from '../plugin';
import type { CallbackRow } from '../collection';
import { REGISTER, RESOURCE, WAIT } from '../../constants';

describe('workflow callback', () => {
  let app: MockServer;
  let engine: WorkflowPlugin;
  let plugin: CallbackPlugin;
  let token: string;
  let userId: string;

  beforeAll(async () => {
    app = await getApp({
      resourcer: { prefix: '/api' },
      plugins: ['error-handler', 'data-source-main', 'api-keys', [CallbackPlugin, { name: 'workflow-callback' }]],
      acl: true,
      registerActions: true,
    });
    engine = app.pm.get('workflow');
    plugin = app.pm.get('workflow-callback');
    const user = await app.db.getRepository('users').findOne();
    userId = String(user.id);
    const role = 'callback_sender';
    const admin = await app.agent().login(user);
    const grant = await admin.resource('roles').create({
      values: { name: role, title: 'Callback sender', snippets: ['pm.plugin-workflow-callback.receive'] },
    });
    expect(grant.status).toBe(200);
    await app.db.getRepository('rolesUsers').create({ values: { roleName: role, userId: user.id } });
    token = await app.pm
      .get<APIKeys>('api-keys')
      .generateAPIKey({ username: user.get('username'), role, name: 'callback test', expiresIn: '1h' });
  }, 120000);
  afterAll(async () => {
    await app?.destroy();
  });

  it('keeps one receipt per native job after schema sync', async () => {
    const rows = app.db.getModel<CallbackRow>(RESOURCE);
    const values = { executionId: 1, userId, state: 'waiting', expiresAtMs: Date.now() + 60000 };
    const waitId = randomUUID();
    const jobId = String(engine.snowflake.getUniqueID());
    try {
      await rows.create({ ...values, waitId, jobId });
      await expect(rows.create({ ...values, waitId: randomUUID(), jobId })).rejects.toMatchObject({
        name: 'SequelizeUniqueConstraintError',
      });
    } finally {
      await rows.destroy({ where: { jobId } });
    }
  });

  function send(waitId: string, body: Record<string, unknown>, header = 'Authorization') {
    return request(app.callback())
      .post('/api/workflowCallbacks:receive/' + waitId)
      .set(header, header === 'Authorization' ? 'Bearer ' + token : token)
      .send(body);
  }

  async function scenario(
    options: {
      early?: boolean;
      continueOnTimeout?: boolean;
      userId?: string;
      reference?: boolean;
      pendingAfter?: boolean;
    } = {},
  ) {
    const workflow = await app.db
      .getModel<WorkflowModel>('workflows')
      .create({ enabled: true, type: 'asyncTrigger', sync: false });
    const register = await workflow.createNode({
      type: REGISTER,
      config: {
        userId: options.userId ?? userId,
        timeoutSeconds: 900,
        ...(options.reference ? { referenceField: 'orderId', referenceValue: 'A' } : {}),
      },
    });
    const previous = options.early ? await workflow.createNode({ type: 'prompt', upstreamId: register.id }) : register;
    if (previous !== register) await register.update({ downstreamId: previous.id });
    const wait = await workflow.createNode({
      type: WAIT,
      upstreamId: previous.id,
      config: {
        waitId: '{{$jobsMapByNodeKey.' + register.key + '.waitId}}',
        continueOnTimeout: options.continueOnTimeout,
      },
    });
    await previous.update({ downstreamId: wait.id });
    const last = await workflow.createNode({
      type: options.pendingAfter ? 'prompt' : 'echo',
      upstreamId: wait.id,
      config: { path: 'body' },
    });
    await wait.update({ downstreamId: last.id });
    await engine.trigger(workflow, {});
    const rows = app.db.getModel<CallbackRow>(RESOURCE);
    const row = await vi.waitFor(
      async () => {
        const [execution] = await workflow.getExecutions();
        expect(execution).toBeTruthy();
        const receipt = await rows.findOne({ where: { executionId: execution.id } });
        expect(receipt).toBeTruthy();
        if (!options.early) expect(receipt.jobId).toBeTruthy();
        return receipt;
      },
      { timeout: 10000 },
    );
    const [execution] = await workflow.getExecutions();
    return { workflow, row, execution, previous, wait, last };
  }
  async function finished(
    execution: { reload(): Promise<unknown>; status: number },
    status = Number(EXECUTION_STATUS.RESOLVED),
  ) {
    await vi.waitFor(
      async () => {
        await execution.reload();
        expect(execution.status).toBe(status);
      },
      { timeout: 10000 },
    );
  }

  it('resumes the correlated job once with its JSON body across duplicate deliveries', async () => {
    const first = await scenario({ reference: true });
    await engine.trigger(first.workflow, {});
    const second = await vi.waitFor(
      async () => {
        const runs = await first.workflow.getExecutions();
        const execution = runs.find((run) => String(run.id) !== String(first.execution.id));
        expect(execution).toBeTruthy();
        const [waiting] = await execution.getJobs({ where: { nodeId: first.wait.id } });
        expect(waiting.status).toBe(JOB_STATUS.PENDING);
        expect(waiting.result.waitId).not.toBe(first.row.waitId);
        return execution;
      },
      { timeout: 10000 },
    );
    const body = { orderId: 'A', eventId: 'evt1', nested: { score: 9 } };
    expect((await send(first.row.waitId, { ...body, orderId: 'B' })).status).toBe(409);
    const responses = await Promise.all([send(first.row.waitId, body), send(first.row.waitId, body, 'X-API-Key')]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 202]);
    expect((await send(first.row.waitId, { nested: { score: 9 }, eventId: 'evt1', orderId: 'A' })).status).toBe(200);
    expect((await send(first.row.waitId, { ...body, eventId: 'evt2' })).status).toBe(409);
    await finished(first.execution);
    const jobs = await first.execution.getJobs({ where: { nodeId: first.last.id } });
    expect(jobs.map((job) => job.result)).toEqual([body]);
    expect((await second.reload()).status).toBe(EXECUTION_STATUS.STARTED);
  });

  it('accepts early delivery and exposes the body after the wait attaches', async () => {
    const { row, previous, execution, last } = await scenario({ early: true });
    const body = { data: ['early'] };
    expect((await send(row.waitId, body)).status).toBe(202);
    const prompt = await vi.waitFor(async () => {
      const found = await app.db
        .getModel<JobModel>('jobs')
        .findOne({ where: { nodeId: previous.id, executionId: execution.id } });
      expect(found).toBeTruthy();
      return found;
    });
    prompt.set({ status: JOB_STATUS.RESOLVED });
    await engine.resume(prompt);
    await finished(execution);
    expect((await execution.getJobs({ where: { nodeId: last.id } }))[0].result).toEqual(body);
  });

  it.each([false, true])('expires by DB deadline with continueOnTimeout=%s', async (continueOnTimeout) => {
    const { row, execution, wait, last } = await scenario({ continueOnTimeout });
    await row.update({ expiresAtMs: 1, nextCheckMs: 0 });
    expect((await send(row.waitId, {})).status).toBe(410);
    await finished(execution, continueOnTimeout ? EXECUTION_STATUS.RESOLVED : EXECUTION_STATUS.FAILED);
    const [timedOut] = await execution.getJobs({ where: { nodeId: wait.id } });
    expect(timedOut.result).toMatchObject({ outcome: 'timeout', body: null });
    expect(await execution.getJobs({ where: { nodeId: last.id } })).toHaveLength(continueOnTimeout ? 1 : 0);
  });

  it('rejects invalid credentials, missing grants, wrong accounts and cancelled executions', async () => {
    const own = await scenario();
    const other = await scenario({ userId: '999999' });
    const url = '/api/workflowCallbacks:receive/' + own.row.waitId;
    expect((await request(app.callback()).post(url).send({})).status).toBe(401);
    const invalid = await request(app.callback()).post(url).set('Authorization', 'Bearer invalid').send({});
    expect(invalid.status).toBe(401);
    const role = 'callback_no_access';
    await app.db.getRepository('roles').create({ values: { name: role } });
    await app.db.getRepository('rolesUsers').create({ values: { userId, roleName: role } });
    const denied = app.authManager.jwt.sign({ userId, roleName: role }, { expiresIn: '1h' });
    expect(
      (
        await request(app.callback())
          .post(url)
          .set('Authorization', 'Bearer ' + denied)
          .send({})
      ).status,
    ).toBe(403);
    expect((await send(other.row.waitId, {})).status).toBe(404);
    expect((await send(randomUUID(), {})).status).toBe(404);
    await own.execution.update({ status: EXECUTION_STATUS.CANCELED });
    expect((await send(own.row.waitId, {})).status).toBe(410);
  });

  it('recovers a committed receipt after a failed queue publication', async () => {
    const { row, execution, last } = await scenario();
    const publish = vi.spyOn(engine, 'resume').mockRejectedValueOnce(new Error('queue offline'));
    try {
      expect(await plugin.service.receive(row.waitId, userId, { restored: true })).toBe(202);
      await vi.waitFor(() => expect(publish).toHaveBeenCalled(), { timeout: 5000 });
      await row.reload();
      expect(row.state).toBe('received');
      expect(Number(row.nextCheckMs)).toBeGreaterThan(0);
      await row.update({ nextCheckMs: 0 });
      await finished(execution);
      expect((await execution.getJobs({ where: { nodeId: last.id } })).map((job) => job.result)).toEqual([
        { restored: true },
      ]);
    } finally {
      publish.mockRestore();
    }
  });

  it('ignores stale queue deliveries while the next job is still pending', async () => {
    const { row, execution, last, wait } = await scenario({ pendingAfter: true });
    const pending = await app.db.getModel<JobModel>('jobs').findByPk(row.jobId);
    expect((await send(row.waitId, { event: 'ready' })).status).toBe(202);
    await vi.waitFor(
      async () => {
        expect(await execution.getJobs({ where: { nodeId: last.id } })).toHaveLength(1);
      },
      { timeout: 5000 },
    );
    const process = vi.spyOn(plugin.service, 'result');
    try {
      await engine.resume(pending);
      await vi.waitFor(() => expect(process).toHaveBeenCalled(), { timeout: 5000 });
      expect(await process.mock.results[0].value).toBeNull();
      expect(await execution.getJobs({ where: { nodeId: last.id } })).toHaveLength(1);
      const waitJobs = await execution.getJobs({ where: { nodeId: wait.id } });
      expect(waitJobs.map((job) => String(job.id))).toEqual([String(row.jobId)]);
      expect(waitJobs[0].status).toBe(JOB_STATUS.RESOLVED);
    } finally {
      process.mockRestore();
    }
  });

  it('uses only the wait ID in the URL and rejects unsupported bodies or headers', async () => {
    const first = await scenario();
    const second = await scenario();
    const url = '/api/workflowCallbacks:receive/' + first.row.waitId;
    const post = () =>
      request(app.callback())
        .post(url)
        .set('Authorization', 'Bearer ' + token);
    expect((await post().type('text').send('text')).status).toBe(415);
    expect((await post().send({ oversized: 'x'.repeat(66000) })).status).toBe(413);
    expect((await post().set('X-API-Key', token).send({})).status).toBe(400);
    const batch = [{ correct: true }, { value: 7 }];
    expect((await post().query({ filterByTk: second.row.waitId }).send(batch)).status).toBe(202);
    expect((await second.row.reload()).state).toBe('waiting');
    expect((await first.row.reload()).payload).toEqual(batch);
  });

  it('resumes a receipt accepted before an application restart', async () => {
    const { row, execution, last } = await scenario();
    const oldPublisher = vi.spyOn(engine, 'resume').mockRejectedValue(new Error('worker stopping'));
    try {
      expect((await send(row.waitId, { persisted: true })).status).toBe(202);
      expect((await app.db.getModel<JobModel>('jobs').findByPk(row.jobId)).status).toBe(JOB_STATUS.PENDING);
      await app.restart();
      engine = app.pm.get('workflow');
      plugin = app.pm.get('workflow-callback');
      const saved = await app.db.getModel<CallbackRow>(RESOURCE).findByPk(row.waitId);
      expect(saved.payload).toEqual({ persisted: true });
      await saved.update({ nextCheckMs: 0 });
      const restarted = await app.db.getModel<ExecutionModel>('executions').findByPk(execution.id);
      await finished(restarted);
      expect((await restarted.getJobs({ where: { nodeId: last.id } })).map((job) => job.result)).toEqual([
        { persisted: true },
      ]);
    } finally {
      oldPublisher.mockRestore();
    }
  }, 30000);

  it('skips recovery sweeps on non-serving nodes and validates incomplete node configs cleanly', async () => {
    const serving = vi.spyOn(engine, 'serving').mockReturnValue(false);
    const findAll = vi.spyOn(app.db.getModel<CallbackRow>(RESOURCE), 'findAll');
    try {
      await plugin.service.recover(() => undefined);
      expect(findAll).not.toHaveBeenCalled();
    } finally {
      findAll.mockRestore();
      serving.mockRestore();
    }

    const instruction = engine.instructions.get(REGISTER);
    expect(instruction.validateConfig?.({ userId, referenceField: 'orderId' })).toMatchObject({
      referenceField: expect.any(String),
    });
    expect(instruction.validateConfig?.({ userId, referenceField: 'orderId', referenceValue: 'A' })).toBeNull();

    const unconfigured = await app.db
      .getModel<WorkflowModel>('workflows')
      .create({ enabled: true, type: 'asyncTrigger', sync: false });
    const emptyRegister = await unconfigured.createNode({ type: REGISTER, config: null as unknown as object });
    await engine.trigger(unconfigured, {});
    await vi.waitFor(async () => {
      const [run] = await unconfigured.getExecutions();
      expect(run?.status).toBe(EXECUTION_STATUS.ERROR);
      const [job] = await run.getJobs({ where: { nodeId: emptyRegister.id } });
      expect(job.status).toBe(JOB_STATUS.ERROR);
      expect(job.result).toMatchObject({ message: expect.stringContaining('integration user ID') });
    });
  });
});
