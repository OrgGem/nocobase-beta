// SPDX-License-Identifier: Apache-2.0

import type { Database, Model } from '@nocobase/database';
import type { Transaction } from 'sequelize';
import { TEST_DATASET_REVISIONS_COLLECTION, TEST_DATASETS_COLLECTION } from '../../shared/constants';
import type { TestDatasetRecord } from '../../shared/types';
import { computePayloadSha256 } from './CallbackContractService';

const baselineFields = [
  'seedTables',
  'seedSql',
  'inputPayload',
  'expectedOutput',
  'expectedDbState',
  'diffRules',
] as const;
const managedFields = ['baselineVersion', 'lastApprovedBy', 'lastApprovedAt'];
const approval = Symbol('recorded baseline approval');

export function baselineDigest(dataset: TestDatasetRecord): string {
  return computePayloadSha256(baselineFields.map((field) => dataset[field] ?? null));
}

// Approval already holds the dataset lock and writes a revision linked to the test result.
export function approvalWriteOptions(transaction: Transaction) {
  return { transaction, baselineWrite: approval };
}

interface EditOptions {
  transaction?: Transaction;
  baselineWrite?: symbol;
  context?: { state?: { currentUser?: { id?: number; username?: string } } };
}

function rejectStaleEdit(): never {
  throw Object.assign(new Error('Dataset baseline changed. Reload the dataset before editing.'), { status: 409 });
}

async function versionCatalogEdit(row: Model, options: EditOptions = {}) {
  if (options.baselineWrite === approval) return;
  if (managedFields.some((field) => row.changed(field))) rejectStaleEdit();
  if (!baselineFields.some((field) => row.changed(field))) return;
  const transaction = options.transaction;
  if (!transaction) throw new Error('Editing a dataset baseline requires a transaction');
  const current = await row.db.getModel(TEST_DATASETS_COLLECTION).findOne({
    where: { id: row.get('id'), tenantId: row.get('tenantId') },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!current || Number(current.get('baselineVersion') ?? 1) !== Number(row.get('baselineVersion') ?? 1)) {
    rejectStaleEdit();
  }
  const previous = current.toJSON() as TestDatasetRecord;
  const edited = row.toJSON() as TestDatasetRecord;
  if (baselineDigest(previous) === baselineDigest(edited)) return;
  const next = Number(previous.baselineVersion ?? 1) + 1;
  const actor = options.context?.state?.currentUser;
  await row.db.getRepository(TEST_DATASET_REVISIONS_COLLECTION).create({
    transaction,
    values: {
      tenantId: previous.tenantId,
      datasetId: previous.id,
      baselineVersion: next,
      previousExpectedOutput: previous.expectedOutput ?? null,
      newExpectedOutput: edited.expectedOutput ?? null,
      previousExpectedDbState: previous.expectedDbState ?? null,
      newExpectedDbState: edited.expectedDbState ?? null,
      originalDiffHash: baselineDigest(previous),
      approvedBy: actor?.username ?? null,
      approvedByUserId: actor?.id ?? null,
    },
  });
  // A catalog edit is not a QA approval. Only approval revisions have a runId and approvedAt.
  row.set({ baselineVersion: next, lastApprovedBy: null, lastApprovedAt: null });
}

function rejectUnversionedBulkEdits(options: { attributes?: Record<string, unknown> }) {
  if ([...baselineFields, ...managedFields].some((field) => Object.hasOwn(options.attributes ?? {}, field))) {
    throw Object.assign(new Error('Dataset baseline updates require individual record hooks'), { status: 409 });
  }
}

export function registerDatasetEdits(db: Database) {
  unregisterDatasetEdits(db);
  db.on(`${TEST_DATASETS_COLLECTION}.beforeUpdate`, versionCatalogEdit);
  db.on(`${TEST_DATASETS_COLLECTION}.beforeBulkUpdate`, rejectUnversionedBulkEdits);
}

export function unregisterDatasetEdits(db: Database) {
  db.off(`${TEST_DATASETS_COLLECTION}.beforeUpdate`, versionCatalogEdit);
  db.off(`${TEST_DATASETS_COLLECTION}.beforeBulkUpdate`, rejectUnversionedBulkEdits);
}
