/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { Op, Transaction } from '@nocobase/database';
import { QueryTypes } from 'sequelize';
import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { ExecutionModel, FlowNodeModel, JobModel, Processor } from '@nocobase/plugin-workflow';
import { DEFAULT_TIMEOUT, MAX_TIMEOUT, RESOURCE, waitIdPattern } from '../constants';
import type { CallbackBody, CallbackRow } from './collection';

const RETRY_MS = 30_000;
const PURGE_INTERVAL_MS = 60_000;
const RETENTION_MS = 7 * 24 * 3_600_000;
export const SWEEP_MS = 5_000;

export class CallbackConfigError extends Error {}

export function isCallbackBody(value: unknown): value is CallbackBody {
  return typeof value === 'object' && value !== null;
}

export class CallbackService {
  private nextPurgeMs = 0;

  constructor(private workflow: WorkflowPlugin) {}
  private get db() {
    return this.workflow.db;
  }
  private get rows() {
    return this.db.getModel<CallbackRow>(RESOURCE);
  }
  private get jobs() {
    return this.db.getModel<JobModel>('jobs');
  }

  private async clock(transaction?: Transaction): Promise<number> {
    const dialect = this.db.sequelize.getDialect();
    const expression =
      dialect === 'postgres'
        ? 'extract(epoch from clock_timestamp()) * 1000'
        : dialect === 'sqlite'
          ? "round((julianday('now') - 2440587.5) * 86400000)"
          : 'unix_timestamp(current_timestamp(3)) * 1000';
    const [row] = await this.db.sequelize.query<{ ms: string | number }>('SELECT ' + expression + ' AS ms', {
      type: QueryTypes.SELECT,
      transaction,
    });
    return Math.floor(Number(row.ms));
  }

  private transaction<T>(work: (tx: Transaction) => Promise<T>) {
    return this.db.sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, work);
  }

  async register(config: Record<string, unknown>, executionId: number) {
    const { userId, timeoutSeconds = DEFAULT_TIMEOUT, referenceField, referenceValue } = config;
    if (!['string', 'number'].includes(typeof userId) || !/^[1-9]\d{0,18}$/.test(String(userId))) {
      throw new CallbackConfigError('Invalid integration user ID');
    }
    if (
      typeof timeoutSeconds !== 'number' ||
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > MAX_TIMEOUT
    ) {
      throw new CallbackConfigError('Invalid callback timeout');
    }
    if (referenceField || (referenceValue != null && referenceValue !== '')) {
      if (
        typeof referenceField !== 'string' ||
        !referenceField.trim() ||
        referenceField.length > 255 ||
        !['string', 'number'].includes(typeof referenceValue) ||
        !String(referenceValue).length ||
        String(referenceValue).length > 255
      ) {
        throw new CallbackConfigError('Invalid reference field or value');
      }
    }
    const waitId = randomUUID();
    const expiresAtMs = (await this.clock()) + timeoutSeconds * 1000;
    await this.rows.create({
      waitId,
      executionId,
      userId: String(userId),
      referenceField: referenceField || null,
      referenceValue: referenceField ? String(referenceValue) : null,
      state: 'waiting',
      expiresAtMs,
      nextCheckMs: expiresAtMs,
    });
    const prefix = (this.workflow.app.resourceManager.options.prefix || process.env.API_BASE_PATH || '/api').replace(
      /^\/+|\/+$/g,
      '',
    );
    return {
      waitId,
      callbackPath: '/' + (prefix ? prefix + '/' : '') + RESOURCE + ':receive/' + waitId,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async attach(
    waitId: unknown,
    node: FlowNodeModel,
    previous: JobModel | null,
    processor: Processor,
    onError?: (error: unknown) => void,
  ) {
    if (typeof waitId !== 'string' || !waitIdPattern.test(waitId)) {
      throw new CallbackConfigError('Invalid callback wait ID');
    }
    let ready = false;
    const job = await this.transaction(async (transaction) => {
      const row = await this.rows.findByPk(waitId, { transaction, lock: true });
      if (!row || String(row.executionId) !== String(processor.execution.id) || row.jobId != null) {
        throw new CallbackConfigError('Callback registration is unavailable for this job');
      }
      // Bind the native job and its receipt in one commit, including when the callback arrived first.
      const created = await this.jobs.create(
        {
          id: this.workflow.snowflake.getUniqueID().toString(),
          executionId: processor.execution.id,
          nodeId: node.id,
          nodeKey: node.key,
          upstreamId: previous?.id,
          startedAt: new Date(),
          status: JOB_STATUS.PENDING,
          result: { waitId },
        },
        { transaction },
      );
      ready = row.state !== 'waiting';
      await row.update({ jobId: created.id, nextCheckMs: ready ? 0 : row.expiresAtMs }, { transaction });
      return created;
    });
    if (ready) {
      const wake = setTimeout(() => {
        this.deliver(waitId, onError);
      }, 20);
      wake.unref();
    }
    return job;
  }

  async receive(
    waitId: string,
    userId: string,
    body: CallbackBody,
    onError?: (error: unknown) => void,
  ): Promise<number> {
    if (!waitIdPattern.test(waitId)) return 404;
    let ready = false;
    const status = await this.transaction(async (transaction) => {
      const row = await this.rows.findOne({ where: { waitId, userId }, transaction, lock: true });
      if (!row) return 404;
      if (row.state === 'received') return isDeepStrictEqual(row.payload, body) ? 200 : 409;
      const execution = await this.db
        .getModel<ExecutionModel>('executions')
        .findByPk(row.executionId, { transaction, lock: true });
      if (row.jobId != null) {
        const job = await this.jobs.findByPk(row.jobId, { transaction, lock: true });
        if (job?.status !== JOB_STATUS.PENDING) return 410;
      }
      const now = await this.clock(transaction);
      if (
        !execution ||
        execution.status !== EXECUTION_STATUS.STARTED ||
        (execution.expiresAt && execution.expiresAt.getTime() <= now) ||
        row.state === 'timeout' ||
        Number(row.expiresAtMs) <= now
      ) {
        return 410;
      }
      if (row.referenceField) {
        if (Array.isArray(body)) return 409;
        const value = body[row.referenceField];
        if (
          !Object.prototype.hasOwnProperty.call(body, row.referenceField) ||
          !['string', 'number'].includes(typeof value) ||
          String(value) !== row.referenceValue
        ) {
          return 409;
        }
      }
      ready = row.jobId != null;
      await row.update({ state: 'received', payload: body, nextCheckMs: 0 }, { transaction });
      return 202;
    });
    if (status === 202 && ready) {
      await this.deliver(waitId, onError);
    }
    return status;
  }

  async result(job: JobModel, continueOnTimeout: boolean) {
    // The dispatcher acquired the execution lock after loading its job. Re-read inside the lock on every delivery.
    const fresh = await this.jobs.findByPk(job.id);
    if (fresh?.status !== JOB_STATUS.PENDING) return null;
    const row = await this.rows.findOne({ where: { jobId: job.id, executionId: job.executionId } });
    if (!row || row.state === 'waiting') return null;
    const timedOut = row.state === 'timeout';
    fresh.set({
      status: timedOut && !continueOnTimeout ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
      result: { waitId: row.waitId, outcome: row.state, body: row.payload },
    });
    return fresh;
  }

  private async claim(waitId: string) {
    return this.transaction(async (transaction) => {
      const row = await this.rows.findByPk(waitId, { transaction, lock: true });
      const now = await this.clock(transaction);
      if (!row || row.nextCheckMs == null || Number(row.nextCheckMs) > now) return null;
      const execution = await this.db.getModel<ExecutionModel>('executions').findByPk(row.executionId, { transaction });
      const job = row.jobId == null ? null : await this.jobs.findByPk(row.jobId, { transaction });
      if (
        !execution ||
        execution.status !== EXECUTION_STATUS.STARTED ||
        (row.jobId != null && job?.status !== JOB_STATUS.PENDING)
      ) {
        await row.update({ nextCheckMs: null, purgeAtMs: now + RETENTION_MS }, { transaction });
        return null;
      }
      if (row.state === 'waiting' && Number(row.expiresAtMs) <= now) row.set('state', 'timeout');
      // This lease is also the retry deadline if publication or the receiving worker fails.
      await row.update({ state: row.state, nextCheckMs: now + (job ? RETRY_MS : 3_600_000) }, { transaction });
      return job;
    });
  }

  async deliver(waitId: string, onError?: (error: unknown) => void) {
    try {
      const job = await this.claim(waitId);
      if (job) await this.workflow.resume(job);
    } catch (error) {
      onError?.(error);
    }
  }

  async recover(onError: (error: unknown) => void) {
    if (!this.workflow.serving()) return;
    const now = await this.clock();
    const due = { [Op.lte]: now };
    if (now >= this.nextPurgeMs) {
      this.nextPurgeMs = now + PURGE_INTERVAL_MS;
      await this.rows.destroy({ where: { purgeAtMs: due } });
    }
    const rows = await this.rows.findAll({
      attributes: ['waitId'],
      where: { nextCheckMs: due },
      order: [
        ['nextCheckMs', 'ASC'],
        ['waitId', 'ASC'],
      ],
      limit: 100,
    });
    for (const row of rows) {
      await this.deliver(row.waitId, onError);
    }
  }
}
