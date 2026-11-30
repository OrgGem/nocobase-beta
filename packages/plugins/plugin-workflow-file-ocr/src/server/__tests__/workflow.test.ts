/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import WorkflowPlugin, { JOB_STATUS, type WorkflowModel } from '@nocobase/plugin-workflow';
import { TesseractRunner } from 'plugin-file-preview-auth';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import OcrPlugin, { byteLimit, openStream } from '../plugin';
import requests from '../collections/file-ocr-requests';
import results from '../../../../plugin-file-preview-auth/src/server/collections/attachment-ocr-results';
import type { AttachmentModel, PluginFileManagerServer } from '@nocobase/plugin-file-manager';

let app: MockServer;
let plugin: OcrPlugin;
beforeAll(async () => {
  app = await getApp({ plugins: [], skipSupervisor: true });
  app.db.collection({ name: 'attachments', fields: [{ type: 'string', name: 'filename' }] });
  app.db.collection(requests);
  app.db.collection(results);
  await app.db.sync();
  await app.pm.add(OcrPlugin, { name: 'plugin-workflow-file-ocr', enabled: true });
  plugin = app.pm.get('plugin-workflow-file-ocr');
  await plugin.load();
  await app.emitAsync('afterStart', app);
});
afterAll(async () => {
  await app?.destroy();
});

it('provisions a native collection workflow and deduplicates requests', async () => {
  const flow = await app.db.getRepository('workflows').findOne({ filter: { key: 'file-ocr' } });
  expect(flow.type).toBe('collection');
  expect(flow.sync).toBe(false);
  const attachment = await app.db.getRepository('attachments').create({ values: { filename: 'test.pdf' } });
  // Avoid invoking host binaries; request admission is independently tested with native DB transactions.
  await flow.update({ enabled: false });
  await expect(plugin.request(attachment.id)).rejects.toThrow();
  await flow.update({ enabled: true });
  const trigger = app.pm.get<WorkflowPlugin>('workflow').triggers.get('collection');
  trigger.off(flow as WorkflowModel);
  await plugin.request(attachment.id);
  await plugin.request(attachment.id);
  expect(await app.db.getRepository('fileOcrRequests').count({ filter: { attachmentId: attachment.id } })).toBe(1);
  const result = await app.db
    .getRepository('attachmentOcrResults')
    .findOne({ filter: { attachmentId: attachment.id } });
  expect(result.status).toBe('pending-ocr');
});

it('rejects a request from a different workflow without changing ownership', async () => {
  const request = await app.db.getRepository('fileOcrRequests').findOne({});
  await expect(plugin.process(request.id, 999, -1)).rejects.toThrow('not bound');
  await request.reload();
  expect(request.state).toBe('queued');
});

it('limits streamed bytes', async () => {
  await expect(
    pipeline(
      Readable.from([Buffer.alloc(6)]),
      byteLimit(5),
      new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
    ),
  ).rejects.toThrow('size limit');
});

it('cancels storage resolution and closes a stream arriving after cancellation', async () => {
  let resolveStream!: (value: Awaited<ReturnType<PluginFileManagerServer['getFileStream']>>) => void;
  const controller = new AbortController();
  const manager = {
    getFileStream: () =>
      new Promise<Awaited<ReturnType<PluginFileManagerServer['getFileStream']>>>((resolve) => {
        resolveStream = resolve;
      }),
  };
  const pending = openStream(manager, {} as AttachmentModel, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  const stream = Readable.from(['late']);
  resolveStream({ stream, contentType: 'image/png' });
  await Promise.resolve();
  expect(stream.destroyed).toBe(true);
});

it('runs through the native collection trigger and persists a real workflow job', async () => {
  const flow = await app.db.getRepository('workflows').findOne({ filter: { key: 'file-ocr' } });
  const workflow = app.pm.get<WorkflowPlugin>('workflow');
  workflow.triggers.get('collection').on(flow as WorkflowModel);
  const attachment = await app.db.getRepository('attachments').create({ values: { filename: 'native.png' } });
  const manager = app.pm.get<PluginFileManagerServer>('file-manager');
  const dependencies = vi.spyOn(plugin, 'checkDependencies').mockResolvedValue();
  const storage = vi
    .spyOn(manager, 'getFileStream')
    .mockResolvedValue({ stream: Readable.from(['image']), contentType: 'image/png' });
  const engine = vi.spyOn(TesseractRunner.prototype, 'runOcr').mockImplementation(async () => {
    expect(await app.db.getRepository('jobs').count({ filter: { status: JOB_STATUS.PENDING } })).toBeGreaterThan(0);
    return { pages: [{ page_number: 1, items: [] }] };
  });
  const resume = vi.spyOn(app.pm.get<WorkflowPlugin>('workflow'), 'resume').mockResolvedValueOnce(undefined);
  try {
    await plugin.request(attachment.id);
    await vi.waitFor(
      async () => {
        const result = await app.db
          .getRepository('attachmentOcrResults')
          .findOne({ filter: { attachmentId: attachment.id } });
        expect(result.status).toBe('waiting-verify');
      },
      { timeout: 10000 },
    );
    const request = await app.db.getRepository('fileOcrRequests').findOne({ filter: { attachmentId: attachment.id } });
    await vi.waitFor(async () => {
      const jobs = await app.db.getRepository('jobs').find({ filter: { executionId: request.executionId } });
      expect(jobs).toHaveLength(1);
      expect(jobs[0].result).toMatchObject({
        requestId: request.id,
        attachmentId: attachment.id,
        filename: 'native.png',
        pageCount: 1,
        _outputSummary: {
          attachmentId: attachment.id,
          filename: 'native.png',
          pageCount: 1,
        },
      });
      expect(jobs[0].log).toContain('[RESOLVED]');
    });
    await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
    resume.mockRestore();
    await (plugin as unknown as { reconcile(): Promise<void> }).reconcile();
    await vi.waitFor(async () => {
      const execution = await app.db.getRepository('executions').findOne({ filterByTk: request.executionId });
      expect(execution.status).toBe(1);
    });
    await expect(plugin.process(request.id, 999, request.workflowId)).rejects.toThrow('already owned');
    expect(engine).toHaveBeenCalledTimes(1);
  } finally {
    dependencies.mockRestore();
    storage.mockRestore();
    engine.mockRestore();
  }
});

it('drains active OCR on disable before database shutdown', async () => {
  const attachment = await app.db.getRepository('attachments').create({ values: { filename: 'cancel.png' } });
  const dependencies = vi.spyOn(plugin, 'checkDependencies').mockResolvedValue();
  const manager = app.pm.get<PluginFileManagerServer>('file-manager');
  const storage = vi
    .spyOn(manager, 'getFileStream')
    .mockResolvedValue({ stream: Readable.from(['image']), contentType: 'image/png' });
  const engine = vi.spyOn(TesseractRunner.prototype, 'runOcr').mockImplementation(
    (_path, _id, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      }),
  );
  try {
    await plugin.request(attachment.id);
    await vi.waitFor(() => expect(engine).toHaveBeenCalledOnce(), { timeout: 10000 });
    await plugin.beforeDisable();
    const result = await app.db
      .getRepository('attachmentOcrResults')
      .findOne({ filter: { attachmentId: attachment.id } });
    expect(result.status).toBe('failed');
    await expect(plugin.request(attachment.id)).rejects.toThrow('unavailable');
  } finally {
    dependencies.mockRestore();
    storage.mockRestore();
    engine.mockRestore();
  }
});
