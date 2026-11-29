// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { Database, Model, Transaction } from '@nocobase/database';
import type { Document } from '@langchain/core/documents';
import type PluginKnowledgeBaseServer from '../plugin';
import type { IndexAttempt } from './index-lifecycle';
import { endpointFingerprint } from './index-lifecycle';
import { chunkId, type SourceSnapshot, type ExtractedText } from '../pipeline/vectorization';
import { VectorizationBusy, withVectorizationLock } from './vectorization-lock';
export { VectorizationBusy } from './vectorization-lock';

export const RUNS = 'aiKnowledgeBaseVectorizationRuns';
export const BATCH_SIZE = 32;
export type Stage = 'prepare' | 'extract' | 'split' | 'batch' | 'activate' | 'finalize';
export type Summary = Record<string, string | number | boolean | number[]>;
type Artifact = {
  source?: SourceSnapshot;
  configHash?: string;
  embeddingHash?: string;
  extracted?: ExtractedText;
  chunks?: Document[];
  vectors?: Record<string, number[][]>;
};
export type VectorizationRun = {
  id: string;
  documentId: string;
  knowledgeBaseId: string;
  activeKey: string | null;
  requestedRevision: string | null;
  revision: string | null;
  token: string | null;
  status: string;
  stage: Stage;
  workflowId: string | null;
  executionId: string | null;
  attempt: number;
  nextRetryAt: string | Date | null;
  errorCode: string | null;
  chunkCount: number;
  completedBatches: number;
  artifact: Artifact;
  checkpoints: Record<string, Summary>;
};
export class StaleVectorization extends Error {
  constructor() {
    super('KB_RUN_SUPERSEDED');
  }
}

export function storeFingerprint(store: IndexAttempt['vectorStore']): string {
  const db = store.vectorDatabase;
  return createHash('sha256')
    .update(
      JSON.stringify([
        store.id,
        store.llmService,
        store.embeddingModel,
        db.id,
        db.provider,
        endpointFingerprint(db.provider, db.connectParams),
        db.connectParams.tableName ?? db.connectParams.collectionName,
      ]),
    )
    .digest('hex');
}

/** Private durable outbox. Call with the document mutation's transaction and document row lock. */
export async function recordVectorizationRequest(db: Database, document: Model, transaction: Transaction) {
  const id = String(document.get('id'));
  const repo = db.getRepository(RUNS);
  const previous = await repo.findOne({ filter: { activeKey: id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!document.get('indexDeleted') && !['pending', 'retrying'].includes(String(document.get('status'))))
    return previous;
  const revision = document.get('indexRevision') ?? null;
  if (previous && (previous.requestedRevision ?? null) === revision && !document.get('indexDeleted')) return previous;
  if (previous)
    await previous.update(
      { status: 'cancelled', activeKey: null, errorCode: 'KB_RUN_SUPERSEDED', artifact: {} },
      { transaction },
    );
  if (document.get('indexDeleted') || !['pending', 'retrying'].includes(String(document.get('status')))) return null;
  const kb = await db
    .getRepository('aiKnowledgeBases')
    .findOne({ filterByTk: document.get('knowledgeBaseId'), transaction });
  if (!kb || kb.type === 'EXTERNAL_RAG' || !kb.vectorStoreId) return null;
  return repo.create({
    values: {
      documentId: id,
      knowledgeBaseId: String(kb.id),
      activeKey: id,
      requestedRevision: revision,
      status: 'queued',
      stage: 'prepare',
      artifact: {},
      checkpoints: {},
      attempt: 0,
    },
    transaction,
  });
}

export class VectorizationWorkflowService {
  readonly db: Database;
  constructor(private plugin: PluginKnowledgeBaseServer) {
    this.db = plugin.db;
  }

  // The existing create helper sets foreign keys in an update inside its creation transaction.
  onDocumentSaved = async (document: Model, options: { transaction?: Transaction }) => {
    if (!options.transaction) return;
    if (document.get('indexDeleted') || ['pending', 'retrying'].includes(String(document.get('status')))) {
      await recordVectorizationRequest(this.db, document, options.transaction);
    }
  };

  async request(documentId: string) {
    return this.db.sequelize.transaction(async (transaction) => {
      const doc = await this.db.getRepository('aiKnowledgeBaseDocuments').findOne({
        filterByTk: documentId,
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!doc) return null;
      return recordVectorizationRequest(this.db, doc, transaction);
    });
  }

  async get(id: string): Promise<VectorizationRun> {
    const row = await this.db.getRepository(RUNS).findOne({ filterByTk: id });
    if (!row) throw new StaleVectorization();
    return row.toJSON() as VectorizationRun;
  }

  private async patch(run: VectorizationRun, values: Record<string, unknown>) {
    const [count] = await this.db.getCollection(RUNS).model.update(values, {
      where: { id: run.id, activeKey: run.documentId, executionId: run.executionId },
    });
    if (!count) throw new StaleVectorization();
    Object.assign(run, values);
  }

  private async current(run: VectorizationRun, signal?: AbortSignal, assertOwned?: () => Promise<void>) {
    await assertOwned?.();
    signal?.throwIfAborted();
    if (signal && run.executionId) {
      const execution = await this.db.getRepository('executions').findOne({ filterByTk: run.executionId });
      if (execution?.status !== 0) throw new StaleVectorization();
    }
    const latest = await this.get(run.id);
    if (!latest.activeKey || latest.executionId !== run.executionId) throw new StaleVectorization();
    const doc = await this.db.getRepository('aiKnowledgeBaseDocuments').findOne({ filterByTk: run.documentId });
    if (!doc || doc.indexDeleted) throw new StaleVectorization();
    if (run.revision) {
      if (
        doc.indexRevision !== run.revision ||
        (doc.indexWorkerToken !== run.token && doc.activeIndexRevision !== run.revision)
      )
        throw new StaleVectorization();
    } else if ((doc.indexRevision ?? null) !== run.requestedRevision) throw new StaleVectorization();
    return doc;
  }

  private async embeddingFingerprint(name: unknown, transaction?: Transaction) {
    if (typeof name !== 'string') throw new Error('KB_CONFIG_CHANGED');
    const record = await this.db.getRepository('llmServices').findOne({ filter: { name }, transaction });
    return createHash('sha256')
      .update(JSON.stringify(record ? [record.provider, record.options, record.enabled] : null))
      .digest('hex');
  }

  private async store(run: VectorizationRun): Promise<IndexAttempt['vectorStore']> {
    const kb = await this.db.getRepository('aiKnowledgeBases').findOne({ filterByTk: run.knowledgeBaseId });
    const storeRow = kb?.vectorStoreId
      ? await this.db.getCollection('aiVectorStores').model.findByPk(kb.vectorStoreId)
      : null;
    const databaseId = storeRow?.get('vectorDatabaseId');
    const databaseRow = databaseId ? await this.db.getCollection('aiVectorDatabases').model.findByPk(databaseId) : null;
    const store =
      storeRow && databaseRow
        ? ({
            ...storeRow.get({ plain: true }),
            vectorDatabase: databaseRow.get({ plain: true }),
          } as IndexAttempt['vectorStore'])
        : null;
    if (!store?.vectorDatabase || storeFingerprint(store) !== run.artifact.configHash)
      throw new Error('KB_CONFIG_CHANGED');
    if ((await this.embeddingFingerprint(store.llmService)) !== run.artifact.embeddingHash)
      throw new Error('KB_CONFIG_CHANGED');
    if (!['pgvector', 'qdrant'].includes(store.vectorDatabase.provider)) throw new Error('KB_PROVIDER_NOT_SUPPORTED');
    return store;
  }

  async execute(
    id: string,
    executionId: string,
    stage: Stage,
    batch: number | undefined,
    signal?: AbortSignal,
  ): Promise<Summary> {
    const lock = await this.plugin.app.lockManager.tryAcquire(`kb-vectorization:run:${id}`).catch(() => {
      throw new VectorizationBusy();
    });
    return withVectorizationLock(lock, async (assertOwned) => {
      const run = await this.get(id);
      if (run.executionId !== executionId) throw new StaleVectorization();
      const doc = await this.current(run, signal, assertOwned);
      const execution = await this.db.getRepository('executions').findOne({ filterByTk: executionId });
      if (execution?.status !== 0) throw new StaleVectorization();
      const key = stage === 'batch' ? `batch:${batch}` : stage;
      if (run.checkpoints[key]) return run.checkpoints[key];
      await this.patch(run, { status: 'running', stage });
      let result: Summary = { runId: id };
      if (stage === 'prepare') {
        if (!run.revision) {
          const attempt = await this.plugin.indexLifecycle.begin(run.documentId, async (attempt, transaction) => {
            const sourceRecord = await this.db.getRepository('aiKnowledgeBaseDocuments').findOne({
              filterByTk: run.documentId,
              appends: ['file', 'knowledgeBase'],
              transaction,
            });
            if (!sourceRecord) throw new StaleVectorization();
            const source = sourceRecord.toJSON() as SourceSnapshot;
            // Retain only extraction settings; KB options and file storage credentials never enter artifacts.
            const artifact: Artifact = {
              source: {
                id: run.documentId,
                filename: source.filename,
                textContent: source.textContent,
                uploadedById: source.uploadedById,
                meta: source.meta,
                file: source.file
                  ? {
                      id: source.file.id,
                      filename: source.file.filename,
                      path: source.file.path,
                      url: source.file.url,
                      mimetype: source.file.mimetype,
                      extname: source.file.extname,
                      size: source.file.size,
                      storageId: source.file.storageId,
                      updatedAt: source.file.updatedAt,
                    }
                  : undefined,
                knowledgeBase: {
                  id: run.knowledgeBaseId,
                  useDocpixie: source.knowledgeBase.useDocpixie,
                  deleteSourceFile: source.knowledgeBase.deleteSourceFile,
                  accessLevel: source.knowledgeBase.accessLevel,
                },
              },
              configHash: storeFingerprint(attempt.vectorStore),
              embeddingHash: await this.embeddingFingerprint(attempt.vectorStore.llmService, transaction),
            };
            const [claimed] = await this.db.getCollection(RUNS).model.update(
              {
                revision: attempt.revision,
                token: attempt.token,
                artifact,
              },
              { where: { id, activeKey: run.documentId, executionId }, transaction },
            );
            if (!claimed) throw new StaleVectorization();
            Object.assign(run, { revision: attempt.revision, token: attempt.token, artifact });
          });
          if (!attempt) throw new StaleVectorization();
        }
        await this.store(run);
      } else {
        const source = run.artifact.source;
        if (!source || !run.revision || !run.token) throw new Error('KB_CHECKPOINT_MISSING');
        if (stage === 'extract') {
          if (source.file?.id) {
            const file = await this.db.getRepository('aiFiles').findOne({ filterByTk: source.file.id });
            if (!file || new Date(file.updatedAt).getTime() !== new Date(source.file.updatedAt ?? '').getTime())
              throw new Error('KB_SOURCE_CHANGED');
          }
          run.artifact.extracted = await this.plugin.vectorizationPipeline.extract(source);
        } else if (stage === 'split') {
          if (!run.artifact.extracted) throw new Error('KB_CHECKPOINT_MISSING');
          run.artifact.chunks = await this.plugin.vectorizationPipeline.split(
            source,
            run.revision,
            run.artifact.extracted,
          );
          run.chunkCount = run.artifact.chunks.length;
          result = {
            runId: id,
            chunkCount: run.chunkCount,
            batches: Array.from({ length: Math.ceil(run.chunkCount / BATCH_SIZE) }, (_, index) => index),
          };
        } else if (stage === 'batch') {
          const all = run.artifact.chunks;
          if (
            !all ||
            typeof batch !== 'number' ||
            !Number.isInteger(batch) ||
            batch < 0 ||
            batch >= Math.ceil(all.length / BATCH_SIZE)
          ) {
            throw new Error('KB_INVALID_BATCH');
          }
          const offset = batch * BATCH_SIZE;
          const chunks = all.slice(offset, offset + BATCH_SIZE);
          const store = await this.store(run);
          run.artifact.vectors ??= {};
          if (!run.artifact.vectors[String(batch)]) {
            const vectors = await this.plugin.vectorizationPipeline.embed(chunks, store);
            if (
              vectors.length !== chunks.length ||
              vectors.some((v) => !v.length || v.some((n) => !Number.isFinite(n)))
            ) {
              throw new Error('KB_INVALID_EMBEDDINGS');
            }
            run.artifact.vectors[String(batch)] = vectors;
            await this.current(run, signal, assertOwned);
            await this.patch(run, { artifact: run.artifact });
          }
          await this.current(run, signal, assertOwned);
          await this.plugin.vectorizationPipeline.upsert(
            chunks,
            run.artifact.vectors[String(batch)],
            chunks.map((_, index) => chunkId(String(run.revision), offset + index)),
            store,
          );
          delete run.artifact.vectors[String(batch)];
          run.completedBatches += 1;
          result = { runId: id, batch: batch, chunkCount: chunks.length };
        } else if (stage === 'activate') {
          const total = Math.ceil(run.chunkCount / BATCH_SIZE);
          if (
            !run.checkpoints.split ||
            Array.from({ length: total }, (_, i) => i).some((i) => !run.checkpoints[`batch:${i}`])
          ) {
            throw new Error('KB_CHECKPOINT_MISSING');
          }
          await this.store(run);
          // Recovery after an activation commit must not repeat embeddings or reject the cleared worker token.
          if (doc.activeIndexRevision !== run.revision) {
            const activated = await this.plugin.indexLifecycle.activate(run.documentId, run.revision, run.token, {
              chunkCount: run.chunkCount,
              meta: {
                ...source.meta,
                ...(run.artifact.extracted?.docpixieDocumentId
                  ? { docpixieDocumentId: run.artifact.extracted.docpixieDocumentId }
                  : {}),
              },
            });
            if (!activated) throw new StaleVectorization();
          }
        } else if (stage === 'finalize') {
          if (doc.activeIndexRevision !== run.revision) throw new StaleVectorization();
          for (const effect of ['version', 'source', 'webhook']) {
            if (run.checkpoints[effect]) continue;
            await this.current(run, signal, assertOwned);
            await this.plugin.vectorizationPipeline.finalize(source, run.revision, run.chunkCount, effect);
            run.checkpoints[effect] = { done: true };
            await this.patch(run, { checkpoints: run.checkpoints });
          }
        }
      }
      await this.current(run, signal, assertOwned);
      run.checkpoints[key] = result;
      await this.patch(run, {
        artifact: run.artifact,
        checkpoints: run.checkpoints,
        chunkCount: run.chunkCount,
        completedBatches: run.completedBatches,
        ...(stage === 'finalize' ? { errorCode: null } : {}),
      });
      return result;
    });
  }

  async cancel(id: string, code = 'KB_RUN_CANCELLED') {
    const run = await this.get(id);
    if (!run.activeKey) return;
    await this.patch(run, { activeKey: null, status: 'cancelled', errorCode: code, artifact: {} });
    // Prepare may have committed while cancellation waited for the run row. Fence its actual token.
    const latest = await this.get(id);
    if (latest.revision && latest.token)
      await this.plugin.indexLifecycle.fail(latest.documentId, latest.revision, latest.token, code);
  }

  async retryOrFail(id: string, code = 'KB_VECTORIZATION_FAILED') {
    const run = await this.get(id);
    if (!run.activeKey) return;
    try {
      await this.current(run);
    } catch (error) {
      if (!(error instanceof StaleVectorization)) throw error;
      await this.cancel(id, 'KB_RUN_SUPERSEDED');
      return;
    }
    if (run.checkpoints.finalize) {
      await this.patch(run, { status: 'succeeded', activeKey: null, artifact: {}, errorCode: null });
      return;
    }
    if (run.attempt >= 3) {
      const doc = await this.db.getRepository('aiKnowledgeBaseDocuments').findOne({ filterByTk: run.documentId });
      const activated = doc?.activeIndexRevision === run.revision && Boolean(run.revision);
      if (!activated && run.revision && run.token)
        await this.plugin.indexLifecycle.fail(run.documentId, run.revision, run.token, code);
      await this.patch(run, {
        activeKey: null,
        status: activated ? 'succeeded_with_warnings' : 'failed',
        errorCode: code,
        artifact: {},
      });
      return;
    }
    await this.patch(run, {
      status: 'queued',
      executionId: null,
      nextRetryAt: new Date(Date.now() + 30000 * Math.max(1, run.attempt)),
      errorCode: code,
    });
  }
}
