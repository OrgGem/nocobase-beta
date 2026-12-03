/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EXECUTION_STATUS, Instruction, JOB_STATUS } from '@nocobase/plugin-workflow';
import type { FlowNodeModel, JobModel, Processor } from '@nocobase/plugin-workflow';
import type Workflow from '@nocobase/plugin-workflow';
import type { Context, Next } from '@nocobase/actions';
import type { Model, Transaction } from '@nocobase/database';
import { COLLECTION, NAMESPACE } from '../shared/constants';
import { OCR_NODE } from '../shared/workflow';
import type { ReviewEdit } from '../shared/workflow';
import type { OcrMappingProfile } from '../shared/types';
import { ensureDefaultMapping, ensureSettings } from './resources/settings';
import { applyOcrItemChanges, normalizeOcrJson } from './services/json-mapping';

type Snapshot = {
  filename?: string;
  mimetype?: string;
  attachmentId: string | number;
  ocrData: object;
  metadata: unknown;
  mapping: OcrMappingProfile;
};

const SUPPORTED_PREVIEW_EXT_RE = /\.(pdf|png|jpe?g|webp|gif|bmp|tiff?|avif|svg)$/i;

function isSupportedVerifyAttachment(file: Model | null | undefined): boolean {
  if (!file) return false;
  const rawMime = file.get('mimetype');
  const mimetype = typeof rawMime === 'string' ? rawMime.split(';')[0].trim().toLowerCase() : '';
  if (mimetype === 'application/pdf' || mimetype.startsWith('image/')) {
    return true;
  }
  const extOrName = String(file.get('extname') || file.get('filename') || '').trim();
  return SUPPORTED_PREVIEW_EXT_RE.test(extOrName);
}
type TaskResult = { _: string; ocr: { edits: ReviewEdit[]; reason?: string; decision?: string; reviewedAt?: string } };
const actions = [
  { key: 'saveDraft', status: JOB_STATUS.PENDING },
  { key: 'accept', status: JOB_STATUS.RESOLVED },
  { key: 'reject', status: JOB_STATUS.REJECTED },
];

function configure(node: FlowNodeModel) {
  if (node.type !== OCR_NODE) return;
  const config = node.config || {};
  const assignee = config.assigneeId;
  node.set('config', {
    ...config,
    mode: 0,
    assignees: [
      typeof assignee === 'string' && /^\d+$/.test(assignee) && Number.isSafeInteger(Number(assignee))
        ? Number(assignee)
        : assignee,
    ],
    forms: { ocr: { type: 'custom', actions } },
  });
}

export class ReviewInstruction extends Instruction {
  async run(node: FlowNodeModel, prev: JobModel, processor: Processor) {
    const fail = (key: string): never => {
      throw new Error(String(this.workflow.app.i18n.t(key, { ns: NAMESPACE })));
    };
    if (processor.isInstructionSync(node)) fail('OCR review requires an asynchronous workflow');
    const { attachmentId, ocrData, metadata, mappingProfileName, assignees } = processor.getParsedValue(
      node.config,
      node.id,
    );
    const assignee = assignees?.[0];
    const db = this.workflow.app.db;
    if (!['string', 'number'].includes(typeof assignee) || !assignee) fail('One valid reviewer is required');
    const reviewer = await db.getRepository('users').findOne({ filterByTk: assignee, fields: ['id'] });
    // Manual compares the resolved value with the authenticated user's ID using strict equality on submit.
    if (!reviewer || reviewer.get('id') !== assignee) fail('One valid reviewer is required');
    if (!['number', 'string'].includes(typeof attachmentId) || !attachmentId) {
      fail('A PDF or image attachment is required');
    }
    const file = await db.getRepository('attachments').findOne({ filterByTk: attachmentId });
    if (!isSupportedVerifyAttachment(file)) fail('A PDF or image attachment is required');
    if (!ocrData || typeof ocrData !== 'object') fail('OCR JSON is required');
    const profile = mappingProfileName
      ? await db.getRepository(COLLECTION.mappingProfiles).findOne({ filter: { name: mappingProfileName } })
      : await ensureDefaultMapping(db);
    if (!profile || profile.get('enabled') === false) fail('Invalid OCR mapping profile');
    const mapping = profile.toJSON() as OcrMappingProfile;
    if (!mapping.itemsPath || !mapping.valuePath || !normalizeOcrJson(ocrData, mapping).length)
      fail('No OCR items match this mapping');
    const native = this.workflow.instructions.get('manual');
    if (!native) return fail('Enable the Manual workflow plugin');
    const job = (await native.run(node, prev, processor)) as JobModel;
    const rawMime = file?.get('mimetype');
    const snapshot: Snapshot = {
      attachmentId,
      filename: typeof file?.get('filename') === 'string' ? (file.get('filename') as string) : undefined,
      mimetype: typeof rawMime === 'string' && rawMime.trim() ? rawMime.trim() : undefined,
      ocrData,
      metadata: metadata ?? null,
      mapping,
    };
    job.set('meta', { ocrReview: snapshot });
    return job;
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    const output = { ...job.result.ocr };
    delete output.edits;
    job.set('result', output);
    return job;
  }
}

function checkedEdits(edits: unknown, snapshot: Snapshot, invalid: () => Error): ReviewEdit[] {
  if (!Array.isArray(edits)) throw invalid();
  const paths = new Set(normalizeOcrJson(snapshot.ocrData, snapshot.mapping).map((item) => item.path));
  return edits.map((edit) => {
    if (!edit || typeof edit.path !== 'string' || typeof edit.value !== 'string' || !paths.delete(edit.path))
      throw invalid();
    return { path: edit.path, value: edit.value };
  });
}

export function registerReview(workflow: Workflow) {
  const db = workflow.app.db;
  workflow.registerInstruction(OCR_NODE, ReviewInstruction);
  db.on('flow_nodes.beforeCreate', configure);
  db.on('flow_nodes.beforeUpdate', configure);
  // Manual saves task.result under the native job lock, before copying it to the job in the same transaction.
  db.on('workflowManualTasks.beforeUpdate', async (task: Model, options: { transaction?: Transaction }) => {
    if (!task.changed('result')) return;
    const job = await db.getModel('jobs').findByPk(task.get('jobId'), { transaction: options.transaction });
    const snapshot: Snapshot | undefined = job?.get('meta')?.ocrReview;
    if (!snapshot) return;
    const result = task.get('result') as TaskResult;
    const edits = checkedEdits(result?.ocr?.edits, snapshot, () =>
      Object.assign(new Error(String(workflow.app.i18n.t('Invalid OCR edits', { ns: NAMESPACE }))), { status: 400 }),
    );
    if (result._ === 'saveDraft') {
      task.set('result', { _: result._, ocr: { edits } });
      return;
    }
    const decision = result._ === 'accept' ? 'accepted' : 'rejected';
    const output = {
      decision,
      attachmentId: snapshot.attachmentId,
      metadata: snapshot.metadata,
      taskId: task.get('id'),
      reviewerId: task.get('userId'),
      reviewedAt: new Date().toISOString(),
    };
    let data: object | undefined;
    if (decision === 'accepted') {
      data = structuredClone(snapshot.ocrData);
      applyOcrItemChanges(data, snapshot.mapping, edits);
    }
    task.set('result', {
      _: result._,
      ocr: {
        ...output,
        edits,
        ...(decision === 'accepted'
          ? { verifiedData: data }
          : { reason: typeof result.ocr.reason === 'string' ? result.ocr.reason : '' }),
      },
    });
  });
  db.on('executions.afterUpdate', async (execution: Model, { transaction }: { transaction?: Transaction }) => {
    if (!execution.changed('status') || execution.get('status') === EXECUTION_STATUS.STARTED) return;
    const tasks = await db.getRepository('workflowManualTasks').find({
      filter: { executionId: execution.get('id'), status: JOB_STATUS.PENDING, 'node.type': OCR_NODE },
      transaction,
    });
    for (const task of tasks) await task.update({ status: JOB_STATUS.ABORTED }, { transaction });
  });
}

export async function taskDetail(ctx: Context, next: Next) {
  const task = await ctx.db.getRepository('workflowManualTasks').findOne({
    filterByTk: ctx.action.params.filterByTk,
    filter: { userId: ctx.state.currentUser.id },
    appends: ['job', 'execution', 'node', 'user'],
  });
  if (!task) ctx.throw(404);
  if (task.node.type !== OCR_NODE) {
    ctx.body = { ocr: false };
    await next();
    return;
  }
  const snapshot: Snapshot | undefined = task.job?.meta?.ocrReview;
  if (!snapshot) return ctx.throw(409, ctx.t('Review data is not ready', { ns: NAMESPACE }));
  const settings = await ensureSettings(ctx.db);
  const result = (task.result as TaskResult)?.ocr;
  ctx.body = {
    ocr: true,
    title: task.title,
    attachmentId: snapshot.attachmentId,
    filename: snapshot.filename,
    mimetype: snapshot.mimetype,
    reviewer: task.user?.nickname || task.user?.username,
    readOnly: task.status !== JOB_STATUS.PENDING || task.execution.status !== EXECUTION_STATUS.STARTED,
    status: task.status,
    items: normalizeOcrJson(snapshot.ocrData, snapshot.mapping),
    edits: result?.edits || [],
    decision: result?.decision,
    reason: result?.reason,
    reviewedAt: result?.reviewedAt,
    pdfUrl: `/api/filePreviewAuth:download?id=${encodeURIComponent(
      String(snapshot.attachmentId),
    )}&collection=attachments&mode=inline`,
    pdfjsCdnUrl: settings.pdfjsCdnUrl,
    pdfjsWorkerUrl: settings.pdfjsWorkerUrl,
  };
  await next();
}
