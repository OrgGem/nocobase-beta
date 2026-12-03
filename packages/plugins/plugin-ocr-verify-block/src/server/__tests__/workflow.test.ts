/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { getApp } from '@nocobase/plugin-workflow-test';
import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import type { WorkflowModel } from '@nocobase/plugin-workflow';
import type { MockServer } from '@nocobase/test';
import Plugin from '../plugin';
import { DEFAULT_MAPPING } from '../../shared/constants';
import { applyOcrItemChanges, normalizeOcrJson } from '../services/json-mapping';

const original = {
  pages: [
    {
      items: [
        { id: 'a', key: 'total', value: 'one' },
        { id: 'b', key: 'total', value: 'two' },
      ],
    },
  ],
  extra: 'preserved',
};
const path = JSON.stringify(['pages', 0, 'items', 1]);

describe('OCR review task lifecycle', () => {
  let app: MockServer;
  beforeAll(async () => {
    app = await getApp({ plugins: ['workflow-manual', Plugin] });
  });
  afterAll(async () => {
    await app?.destroy();
  });
  async function begin(assignee = true) {
    const user = await app.db.getRepository('users').findOne({});
    const agent = await app.agent().login(user);
    const file = await app.db
      .getRepository('attachments')
      .create({ values: { filename: 'review.pdf', mimetype: 'application/pdf' } });
    const flow = (await app.db
      .getModel('workflows')
      .create({ enabled: false, type: 'collection', config: { collection: 'posts', mode: 1 } })) as WorkflowModel;
    const node = await flow.createNode({
      type: 'ocr-verify',
      config: {
        assigneeId: assignee ? '{{$context.data.reviewerId}}' : null,
        attachmentId: '{{$context.data.attachmentId}}',
        ocrData: '{{$context.data.ocr}}',
        metadata: { batch: 'sample' },
      },
    });
    const next = await flow.createNode({
      type: 'create',
      upstreamId: node.id,
      config: {
        collection: 'posts',
        params: { values: { title: `{{$jobsMapByNodeKey.${node.key}.verifiedData.extra}}` } },
      },
    });
    await node.setDownstream(next);
    const wf = app.pm.get('workflow');
    await wf.trigger(
      flow,
      { data: { id: 1, reviewerId: user.id, attachmentId: file.id, ocr: original } },
      { manually: true },
    );
    const execution = async () => app.db.getRepository('executions').findOne({ filter: { workflowId: flow.id } });
    const tasks = () => app.db.getRepository('workflowManualTasks').find({ filter: { workflowId: flow.id } });
    return { agent, flow, next, user, tasks, execution };
  }
  it.each(['accept', 'reject', 'abort', 'timeout'] as const)('saves a draft and settles via %s', async (action) => {
    const { agent, tasks, execution, next } = await begin();
    await vi.waitFor(async () => expect(await tasks()).toHaveLength(1), { timeout: 5000 });
    const [task] = await tasks();
    const api = agent.resource('ocrReviewTasks');
    const detail = async () => (await api.detail({ filterByTk: task.id })).body.data;
    const submit = (key: string, edits = [{ path, value: 'fixed' }]) =>
      agent
        .resource('workflowManualTasks')
        .submit({ filterByTk: task.id, values: { result: { _: key, ocr: { edits, reason: 'Unreadable total' } } } });
    expect((await detail()).items[1].value).toBe('two');
    expect((await submit('saveDraft', [{ path: 'missing', value: 'wrong' }])).status).toBe(400);
    expect((await submit('saveDraft')).status).toBe(202);
    expect(await detail()).toMatchObject({ readOnly: false, edits: [{ path, value: 'fixed' }] });
    expect((await execution()).get('status')).toBe(EXECUTION_STATUS.STARTED);
    if (action === 'abort' || action === 'timeout') {
      if (action === 'timeout') expect(await app.pm.get('workflow').timeoutManager.abort(await execution())).toBe(true);
      else await (await execution()).update({ status: EXECUTION_STATUS.ABORTED });
      expect(await detail()).toMatchObject({ readOnly: true, status: JOB_STATUS.ABORTED });
    } else {
      expect((await submit(action, [{ path, value: 'final' }])).status).toBe(202);
      await vi.waitFor(
        async () =>
          expect((await execution()).get('status')).toBe(
            action === 'accept' ? EXECUTION_STATUS.RESOLVED : EXECUTION_STATUS.REJECTED,
          ),
        { timeout: 5000 },
      );
      const later = await app.db.getRepository('jobs').find({ filter: { nodeId: next.id } });
      expect(later).toHaveLength(action === 'accept' ? 1 : 0);
      const result = (await app.db.getRepository('jobs').findOne({ filterByTk: task.get('jobId') })).get('result');
      if (action === 'accept') {
        expect(result).toMatchObject({
          taskId: task.id,
          reviewerId: task.userId,
          metadata: { batch: 'sample' },
          decision: 'accepted',
        });
        expect(result.edits).toBeUndefined();
        expect(result.verifiedData).toEqual({
          ...original,
          pages: [{ items: [original.pages[0].items[0], { ...original.pages[0].items[1], value: 'final' }] }],
        });
        expect(later[0].get('result').title).toBe('preserved');
      } else {
        expect(result.verifiedData).toBeUndefined();
        expect(result.reason).toBe('Unreadable total');
      }
      expect((await submit(action)).status).toBe(400);
    }
  });
  it('advances once when two clients accept the same task concurrently', async () => {
    const { agent, tasks, execution, next } = await begin();
    await vi.waitFor(async () => expect(await tasks()).toHaveLength(1), { timeout: 5000 });
    const [task] = await tasks();
    const accept = () =>
      agent
        .resource('workflowManualTasks')
        .submit({ filterByTk: task.id, values: { result: { _: 'accept', ocr: { edits: [] } } } });
    const responses = await Promise.all([accept(), accept()]);
    expect(responses.filter((response) => response.status === 202)).toHaveLength(1);
    expect(responses.some((response) => [400, 409].includes(response.status))).toBe(true);
    await vi.waitFor(async () => expect((await execution()).status).toBe(EXECUTION_STATUS.RESOLVED), { timeout: 5000 });
    expect(await app.db.getRepository('jobs').count({ filter: { nodeId: next.id } })).toBe(1);
  });
  it('fails without creating a todo when no reviewer is assigned', async () => {
    const { tasks, execution } = await begin(false);
    await vi.waitFor(async () => expect((await execution())?.get('status')).toBe(EXECUTION_STATUS.ERROR), {
      timeout: 5000,
    });
    expect(await tasks()).toHaveLength(0);
  });

  it('supports image attachments in ocr-verify workflow tasks via filePreviewAuth:download', async () => {
    const user = await app.db.getRepository('users').findOne({});
    const agent = await app.agent().login(user);
    const imageFile = await app.db
      .getRepository('attachments')
      .create({ values: { filename: 'invoice-scan.png', mimetype: 'image/png' } });
    const flow = (await app.db
      .getModel('workflows')
      .create({ enabled: false, type: 'collection', config: { collection: 'posts', mode: 1 } })) as WorkflowModel;
    await flow.createNode({
      type: 'ocr-verify',
      config: {
        assigneeId: '{{$context.data.reviewerId}}',
        attachmentId: '{{$context.data.attachmentId}}',
        ocrData: '{{$context.data.ocr}}',
      },
    });
    await app.pm
      .get('workflow')
      .trigger(
        flow,
        { data: { id: 2, reviewerId: user.id, attachmentId: imageFile.id, ocr: original } },
        { manually: true },
      );
    const tasks = () => app.db.getRepository('workflowManualTasks').find({ filter: { workflowId: flow.id } });
    await vi.waitFor(async () => expect(await tasks()).toHaveLength(1), { timeout: 5000 });
    const [task] = await tasks();
    const detail = (await agent.resource('ocrReviewTasks').detail({ filterByTk: task.id })).body.data;
    expect(detail).toMatchObject({
      ocr: true,
      filename: 'invoice-scan.png',
      mimetype: 'image/png',
      pdfUrl: `/api/filePreviewAuth:download?id=${encodeURIComponent(
        String(imageFile.id),
      )}&collection=attachments&mode=inline`,
    });
  });
});
it('prefers exact identity and rejects ambiguous legacy labels', () => {
  const data = structuredClone(original);
  applyOcrItemChanges(data, DEFAULT_MAPPING, [{ id: 'b', key: 'total', value: 'fixed' }]);
  expect(normalizeOcrJson(data, DEFAULT_MAPPING).map((item) => item.value)).toEqual(['one', 'fixed']);
  expect(() => applyOcrItemChanges(data, DEFAULT_MAPPING, [{ key: 'total', value: 'wrong' }])).toThrow();
});
