/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod/v4';
import type { Batch, BatchItem, BatchInput } from '../../api/types';
import { decodeCursor, expenseQuerySchema, validateDateRange } from './expense-read';
import { applyPayments } from './payments';
import { ExpenseError, uuidPattern } from './split';

const uuid = z.string().regex(uuidPattern).toLowerCase();
const batchInput = z.strictObject({
  debtorId: uuid,
  items: z
    .array(z.strictObject({ expenseId: uuid, revision: z.number().int().positive() }))
    .min(1)
    .max(50)
    .refine((items) => new Set(items.map((i) => i.expenseId)).size === items.length),
});
interface Target {
  id: string;
  revision: number;
  creator: string;
  payer: string;
  deleted: boolean;
  amount: string | null;
  paid: boolean;
}
export async function lockBatch(db: PoolClient, ledger: string, actor: string, role: string, body: unknown) {
  const parsed = batchInput.safeParse(body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_BATCH', parsed.error.issues[0]?.path.join('.'));
  const input: BatchInput = parsed.data;
  const { rows } = await db.query<Target>(
    `SELECT e.id,e.revision::float8 AS revision,e.creator_id AS creator,e.payer_id AS payer,
    e.deleted_at IS NOT NULL AS deleted,a.amount_vnd::text AS amount,a.paid_at IS NOT NULL AS paid
    FROM money.expenses e LEFT JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id AND a.person_id=$3
    WHERE e.ledger_id=$1 AND e.id=ANY($2::uuid[]) ORDER BY e.id FOR UPDATE OF e`,
    [ledger, input.items.map((i) => i.expenseId), input.debtorId],
  );
  if (rows.length !== input.items.length) throw new ExpenseError(404, 'NOT_FOUND');
  if (role !== 'admin' && rows.some((e) => e.creator !== actor)) throw new ExpenseError(403, 'FORBIDDEN');
  return { input, rows };
}

const headerColumns = `b.id,b.debtor_id AS "debtorId",b.actor_id AS "actorId",
  to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",b.status,
  b.total_vnd::text AS "totalVnd",b.succeeded_vnd::text AS "succeededVnd"`;
type Header = Omit<Batch, 'items'>;
async function withItems(db: PoolClient, ledger: string, headers: Header[]): Promise<Batch[]> {
  const batches = new Map(headers.map((h) => [h.id, { ...h, items: [] as BatchItem[] }]));
  if (!batches.size) return [];
  const { rows } = await db.query<BatchItem & { batchId: string }>(
    `SELECT batch_id AS "batchId",expense_id AS "expenseId",amount_vnd::text AS "amountVnd",title,
    to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",status,applied_revision::float8 AS "appliedRevision"
    FROM money.payment_batch_items WHERE ledger_id=$1 AND batch_id=ANY($2::uuid[]) ORDER BY batch_id,expense_id`,
    [ledger, [...batches.keys()]],
  );
  for (const { batchId, ...item } of rows) batches.get(batchId).items.push(item);
  return [...batches.values()];
}
export async function getBatch(db: PoolClient, ledger: string, id: string) {
  const { rows } = await db.query<Header>(
    `SELECT ${headerColumns} FROM money.payment_batches b WHERE b.ledger_id=$1 AND b.id=$2`,
    [ledger, id],
  );
  if (!rows.length) throw new ExpenseError(404, 'NOT_FOUND');
  return (await withItems(db, ledger, rows))[0];
}
const historyQuery = expenseQuerySchema.omit({ category: true, includeCreated: true });
export async function listBatches(db: PoolClient, ledger: string, query: unknown) {
  const parsed = historyQuery.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY');
  const { from, to, subjectId, cursor, limit } = parsed.data;
  validateDateRange(from, to);
  const scope = JSON.stringify(['batches', ledger, from ?? null, to ?? null, subjectId ?? null]);
  const after = cursor ? decodeCursor(cursor, scope) : undefined;
  if (
    subjectId &&
    !(await db.query('SELECT 1 FROM money.memberships WHERE ledger_id=$1 AND person_id=$2', [ledger, subjectId]))
      .rowCount
  )
    throw new ExpenseError(404, 'NOT_FOUND');
  const { rows } = await db.query<Header>(
    `SELECT ${headerColumns} FROM money.payment_batches b WHERE b.ledger_id=$1
    AND ($2::date IS NULL OR b.created_at>=($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($3::date IS NULL OR b.created_at<($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($4::uuid IS NULL OR b.debtor_id=$4 OR EXISTS (SELECT 1 FROM money.memberships m
        WHERE m.ledger_id=b.ledger_id AND m.person_id=b.debtor_id AND m.assigned_to_id=$4))
    AND ($5::timestamptz IS NULL OR (b.created_at,b.id)<($5::timestamptz,$6::uuid))
    ORDER BY b.created_at DESC,b.id DESC LIMIT $7`,
    [ledger, from ?? null, to ?? null, subjectId ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1],
  );
  const last = rows[limit - 1];
  return {
    items: await withItems(db, ledger, rows.slice(0, limit)),
    nextCursor:
      rows.length > limit ? Buffer.from(JSON.stringify([scope, last.createdAt, last.id])).toString('base64url') : null,
  };
}
export async function createBatch(
  db: PoolClient,
  ledger: string,
  actor: string,
  targets: Awaited<ReturnType<typeof lockBatch>>,
) {
  const { input, rows } = targets;
  const expected = new Map(input.items.map((i) => [i.expenseId, i.revision]));
  let total = 0n;
  for (const row of rows) {
    if (row.deleted) throw new ExpenseError(404, 'NOT_FOUND');
    if (row.revision !== expected.get(row.id)) throw new ExpenseError(409, 'STALE_REVISION');
    if (row.paid) throw new ExpenseError(409, 'PAYMENT_CONFLICT');
    if (row.payer === input.debtorId || !row.amount || row.amount === '0')
      throw new ExpenseError(422, 'INELIGIBLE_PAYMENT');
    total += BigInt(row.amount);
  }
  const id = randomUUID(),
    ids = rows.map((r) => r.id);
  await db.query(
    `INSERT INTO money.payment_batches(id,ledger_id,debtor_id,actor_id,status,total_vnd,succeeded_vnd)
    VALUES($1,$2,$3,$4,'completed',$5,$5)`,
    [id, ledger, input.debtorId, actor, String(total)],
  );
  await db.query(
    `INSERT INTO money.payment_batch_items(ledger_id,batch_id,expense_id,expected_revision,applied_revision,amount_vnd,title,occurred_at,status)
    SELECT e.ledger_id,$2,e.id,e.revision,e.revision+1,a.amount_vnd,e.title,e.occurred_at,'paid'
    FROM money.expenses e JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id
    WHERE e.ledger_id=$1 AND e.id=ANY($3::uuid[]) AND a.person_id=$4`,
    [ledger, id, ids, input.debtorId],
  );
  await applyPayments(db, ledger, actor, input.debtorId, ids, true, id);
  return getBatch(db, ledger, id);
}
