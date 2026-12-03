/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash } from 'node:crypto';
import stableStringify from 'fast-json-stable-stringify';
import type { Pool, PoolClient } from 'pg';
import { ExpenseError, parseExpense, splitExpense, uuidPattern } from './split';
import { getExpense, listExpenses } from './expense-read';

import { lockBatch, createBatch, getBatch, listBatches } from './batches';
import { getReport } from './reports';
import { expenseOverview } from './expense-overview';
import { editMember, listAudit } from './admin';
import { writeProfile, getProfile, profileHash, quoteQr } from './bank';
import { importMeal, listImports } from './imports';
import { assignMember } from './assignments';
import { getBalances, setPayment } from './payments';

export interface ExpenseRequest {
  action:
    | 'audit'
    | 'createTemporaryMember'
    | 'updateMember'
    | 'getProfile'
    | 'putProfile'
    | 'deleteProfile'
    | 'qr'
    | 'imports'
    | 'assignMember'
    | 'previewAssignment'
    | 'report'
    | 'expenseOverview'
    | 'batch'
    | 'batches'
    | 'createBatch'
    | 'payment'
    | 'balances'
    | 'get'
    | 'list'
    | 'delete'
    | 'members'
    | 'preview'
    | 'create'
    | 'update';
  ledger: string;
  actor: string;
  expenseId?: string;
  allocationId?: string;
  batchId?: string;
  memberId?: string;
  body?: unknown;
  key?: string;
  ifMatch?: string;
  ifNoneMatch?: string;
  requestId: string;
  query?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

function requireEditor(actor: string, role: string, expense: { creatorId: string }) {
  if (role !== 'admin' && actor !== expense.creatorId) throw new ExpenseError(403, 'FORBIDDEN');
}
async function members(db: PoolClient, ledger: string, cursor: unknown, requestedLimit: unknown) {
  const limit = Number(requestedLimit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ExpenseError(400, 'INVALID_QUERY');
  let after: string | null = null;
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || cursor.length > 150) throw new ExpenseError(400, 'INVALID_QUERY');
    const [book, id, ...extra] = Buffer.from(cursor, 'base64url').toString().split('/');
    if (book !== ledger || !uuidPattern.test(id ?? '') || extra.length) throw new ExpenseError(400, 'INVALID_QUERY');
    after = id;
  }
  const { rows } = await db.query<{ userId: string }>(
    `SELECT m.person_id AS "userId",p.display_name AS "displayName",
    m.role,m.status,p.is_temporary AS "isTemporary",m.assigned_to_id AS "assignedToUserId",m.revision::float8 AS revision
    FROM money.memberships m JOIN money.people p ON p.id=m.person_id WHERE m.ledger_id=$1 AND ($2::uuid IS NULL OR m.person_id>$2)
    ORDER BY m.person_id LIMIT $3`,
    [ledger, after, limit + 1],
  );
  return {
    items: rows.slice(0, limit),
    nextCursor: rows.length > limit ? Buffer.from(ledger + '/' + rows[limit - 1].userId).toString('base64url') : null,
  };
}

export class ExpenseService {
  constructor(private readonly pool: Pool) {}

  importMeal(ledger: string, authorization: string, key: string, body: unknown, requestId: string) {
    return importMeal(this.pool, ledger, authorization, key, body, requestId);
  }

  async run(req: ExpenseRequest): Promise<{ status: number; body: unknown; revision?: number }> {
    const db = await this.pool.connect();
    try {
      const writing =
        ['createTemporaryMember', 'updateMember', 'putProfile', 'deleteProfile'].includes(req.action) ||
        req.action === 'assignMember' ||
        req.action === 'createBatch' ||
        req.action === 'create' ||
        req.action === 'update' ||
        req.action === 'delete' ||
        req.action === 'payment';
      await db.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Every ledger write locks this row before membership, receipt and expense checks.
      if (writing) await db.query('SELECT id FROM money.ledgers WHERE id=$1 FOR UPDATE', [req.ledger]);
      const auth = await db.query<{ role: string; status: string }>(
        `SELECT role,status FROM money.memberships
        WHERE ledger_id=$1 AND person_id=$2 ${writing ? 'FOR SHARE' : ''}`,
        [req.ledger, req.actor],
      );
      if (!auth.rowCount) throw new ExpenseError(404, 'NOT_FOUND');
      if (auth.rows[0].status !== 'active') throw new ExpenseError(403, 'FORBIDDEN');
      const result = await this.execute(db, req, auth.rows[0].role);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  private async execute(db: PoolClient, req: ExpenseRequest, role: string) {
    const { action, ledger, actor, expenseId } = req;
    const memberWrite = action === 'createTemporaryMember' || action === 'updateMember';
    const bankWrite = action === 'putProfile' || action === 'deleteProfile';
    if ((memberWrite || action === 'audit') && role !== 'admin') throw new ExpenseError(403, 'FORBIDDEN');
    if (action === 'audit') return { status: 200, body: await listAudit(db, ledger, req.query) };
    if (action === 'getProfile') return getProfile(db, req);
    if (action === 'qr') return quoteQr(db, req);
    if (action === 'imports') {
      if (role !== 'admin') throw new ExpenseError(403, 'FORBIDDEN');
      return { status: 200, body: await listImports(db, ledger, req.query) };
    }
    const assigning = action === 'assignMember';
    if ((assigning || action === 'previewAssignment') && role !== 'admin') throw new ExpenseError(403, 'FORBIDDEN');
    if (action === 'previewAssignment') return assignMember(db, ledger, req.memberId, req.body, false);
    if (action === 'report') return { status: 200, body: await getReport(db, ledger, actor, role, req.query) };
    if (action === 'expenseOverview') return { status: 200, body: await expenseOverview(db, ledger, actor, req.query) };
    if (action === 'batch') return { status: 200, body: await getBatch(db, ledger, req.batchId) };
    if (action === 'batches') return { status: 200, body: await listBatches(db, ledger, req.query) };
    if (action === 'balances') return { status: 200, body: await getBalances(db, ledger, actor, role, req.query) };
    if (action === 'members') return { status: 200, body: await members(db, ledger, req.cursor, req.limit) };
    if (action === 'list') return { status: 200, body: await listExpenses(db, ledger, req.query) };
    // A DELETE replay must authorize against the retained row even after the expense disappears from reads.
    const deleting = action === 'delete';
    const tombstone = deleting
      ? (
          await db.query<{ creatorId: string; revision: number; deleted: boolean }>(
            `SELECT creator_id AS "creatorId",revision::float8 AS revision,deleted_at IS NOT NULL AS deleted
      FROM money.expenses WHERE ledger_id=$1 AND id=$2 FOR UPDATE`,
            [ledger, expenseId],
          )
        ).rows[0]
      : undefined;
    if (deleting && !tombstone) throw new ExpenseError(404, 'NOT_FOUND');
    if (tombstone) requireEditor(actor, role, tombstone);
    const existing =
      expenseId && !deleting
        ? await getExpense(db, ledger, expenseId, action === 'update' || action === 'payment')
        : undefined;
    if (action === 'get' && existing) return { status: 200, body: existing, revision: existing.revision };
    if (existing) requireEditor(actor, role, existing);

    const changing = action === 'update' || action === 'payment' || deleting;
    const writing =
      memberWrite || bankWrite || assigning || action === 'createBatch' || action === 'create' || changing;
    if (writing && (!req.key || req.key.length < 16 || req.key.length > 128))
      throw new ExpenseError(400, 'INVALID_KEY');
    if ((changing || action === 'updateMember') && !req.ifMatch) throw new ExpenseError(428, 'PRECONDITION_REQUIRED');
    if ((changing || (assigning && req.ifMatch)) && !/^"[1-9][0-9]*"$/.test(req.ifMatch ?? ''))
      throw new ExpenseError(400, 'INVALID_REVISION');
    const targets = action === 'createBatch' ? await lockBatch(db, ledger, actor, role, req.body) : undefined;
    const input =
      memberWrite || bankWrite || assigning || deleting || action === 'payment' || action === 'createBatch'
        ? undefined
        : parseExpense(req.body, action === 'create');
    const id =
      req.memberId ?? expenseId ?? (input && 'id' in input && typeof input.id === 'string' ? input.id : undefined);
    const operation = operationName(action);
    const canonical = writing
      ? stableStringify([
          action,
          id,
          req.ifMatch ?? null,
          deleting ? null : req.body,
          ...(action === 'payment' ? [req.allocationId] : []),
          ...(bankWrite ? [req.ifNoneMatch || null] : []),
        ])
      : '';
    const hash = bankWrite ? profileHash(canonical) : writing ? createHash('sha256').update(canonical).digest() : null;
    if (writing) {
      const receipt = await db.query<{ matches: boolean; result: { revision: number }; response_status: number }>(
        `SELECT request_hash=$5 AS matches,result,response_status
        FROM money.idempotency_records WHERE ledger_id=$1 AND principal=$2 AND operation=$3 AND key=$4`,
        [ledger, actor, operation, req.key, hash],
      );
      if (receipt.rowCount) {
        const saved = receipt.rows[0];
        if (!saved.matches) throw new ExpenseError(409, 'KEY_CONFLICT');
        if (action === 'create' && id) requireEditor(actor, role, await getExpense(db, ledger, id));
        if (saved.response_status === 204) return { status: 204, body: null };
        return { status: saved.response_status, body: saved.result, revision: saved.result.revision };
      }
    }
    if (memberWrite) {
      const result = await editMember(db, req);
      await recordWrite(db, req, result.id, hash, result.status, result.body);
      return result;
    }
    if (bankWrite) {
      const result = await writeProfile(db, req);
      await recordWrite(db, req, actor, hash, result.status, result.body);
      return result;
    }
    if (assigning) {
      const result = await assignMember(db, ledger, id, req.body, true, req.ifMatch);
      await recordWrite(db, req, id, hash, 200, result.body, {
        sourceId: id,
        targetUserId: result.body.assignment.targetUserId,
      });
      return result;
    }
    if (targets) {
      const batch = await createBatch(db, ledger, actor, targets);
      await recordWrite(db, req, batch.id, hash, 201, batch);
      return { status: 201, body: batch };
    }
    if (tombstone?.deleted) throw new ExpenseError(404, 'NOT_FOUND');
    if (changing && req.ifMatch !== '"' + (tombstone?.revision ?? existing?.revision) + '"')
      throw new ExpenseError(412, 'STALE_REVISION');
    if (action === 'payment') {
      const result = await setPayment(db, ledger, actor, req.allocationId, req.body, existing);
      if (result.changed) await recordWrite(db, req, id, hash, 200, result.expense);
      else await saveReceipt(db, req, id, hash, 200, result.expense);
      return { status: 200, body: result.expense, revision: result.expense.revision };
    }
    if (deleting) {
      const paid = await db.query(
        'SELECT 1 FROM money.allocations WHERE ledger_id=$1 AND expense_id=$2 AND paid_at IS NOT NULL LIMIT 1',
        [ledger, id],
      );
      if (paid.rowCount) throw new ExpenseError(409, 'PAID_ALLOCATION');
      await db.query(
        'UPDATE money.expenses SET deleted_at=now(),updated_at=now(),revision=revision+1 WHERE ledger_id=$1 AND id=$2',
        [ledger, id],
      );
      await recordWrite(db, req, id, hash, 204, null);
      return { status: 204, body: null };
    }
    const ids = [...new Set([input.payerId, ...input.participantIds])];
    const people = await db.query<{ person_id: string; status: string; assigned_to_id: string | null }>(
      `SELECT person_id,status,assigned_to_id
      FROM money.memberships WHERE ledger_id=$1 AND person_id=ANY($2::uuid[]) ORDER BY person_id ${
        writing ? 'FOR SHARE' : ''
      }`,
      [ledger, ids],
    );
    const available = new Set(
      people.rows.filter((p) => p.status === 'active' && !p.assigned_to_id).map((p) => p.person_id),
    );
    if (
      (input.payerId !== existing?.payerId && !available.has(input.payerId)) ||
      input.participantIds.some((p) => !available.has(p) && !existing?.participantIds.includes(p))
    )
      throw new ExpenseError(422, 'INVALID_MEMBER');
    const parts = splitExpense(input);
    for (const paid of existing?.allocations.filter((p) => p.paid) ?? []) {
      if (
        input.payerId !== existing?.payerId ||
        parts.find((p) => p.userId === paid.userId)?.amountVnd !== paid.amountVnd
      )
        throw new ExpenseError(409, 'PAID_ALLOCATION');
    }
    if (action === 'preview')
      return {
        status: 200,
        body: { totalVnd: input.totalVnd, allocations: parts.map(({ userId, amountVnd }) => ({ userId, amountVnd })) },
      };
    if (!id) throw new ExpenseError(422, 'INVALID_EXPENSE');
    const params = [
      ledger,
      id,
      input.payerId,
      input.title,
      input.detail,
      input.occurredAt,
      input.category,
      input.totalVnd,
      input.split.mode,
      input.split.mode === 'equal' ? input.split.roundingUnit : null,
      input.split.mode === 'fixed' ? input.split.fixedPerPersonVnd : null,
    ];
    if (action === 'create') {
      const inserted = await db.query(
        `INSERT INTO money.expenses(ledger_id,id,payer_id,title,detail,occurred_at,category,total_vnd,
        split_mode,rounding_unit,fixed_per_person_vnd,creator_id,source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'manual')
        ON CONFLICT (id) DO NOTHING`,
        [...params, actor],
      );
      if (!inserted.rowCount) throw new ExpenseError(409, 'EXPENSE_EXISTS');
    } else {
      await db.query(
        `UPDATE money.expenses SET payer_id=$3,title=$4,detail=$5,occurred_at=$6,category=$7,total_vnd=$8,
        split_mode=$9,rounding_unit=$10,fixed_per_person_vnd=$11,revision=revision+1,updated_at=now() WHERE ledger_id=$1 AND id=$2`,
        params,
      );
      await db.query('DELETE FROM money.allocations WHERE ledger_id=$1 AND expense_id=$2 AND paid_at IS NULL', [
        ledger,
        id,
      ]);
    }
    await db.query(
      `INSERT INTO money.allocations(ledger_id,expense_id,person_id,position,amount_vnd,pinned_vnd)
      SELECT $1,$2,"userId",position,"amountVnd","pinnedVnd" FROM jsonb_to_recordset($3::jsonb)
      AS x("userId" uuid,position smallint,"amountVnd" bigint,"pinnedVnd" bigint)
      ON CONFLICT (ledger_id,expense_id,person_id) DO UPDATE SET position=excluded.position,pinned_vnd=excluded.pinned_vnd`,
      [ledger, id, JSON.stringify(parts)],
    );
    const body = await getExpense(db, ledger, id);
    const status = action === 'create' ? 201 : 200;
    await recordWrite(db, req, id, hash, status, body);
    return { status, body, revision: body.revision };
  }
}

function operationName(action: ExpenseRequest['action']) {
  if (action === 'createTemporaryMember') return 'member.createTemporary';
  if (action === 'updateMember') return 'member.updateStatus';
  if (action === 'putProfile') return 'bankProfile.put';
  if (action === 'deleteProfile') return 'bankProfile.delete';
  return action === 'assignMember' ? 'member.assign' : 'expense.' + action;
}

async function recordWrite(
  db: PoolClient,
  req: ExpenseRequest,
  id: string,
  hash: Buffer,
  status: number,
  body: unknown,
  changes: Record<string, string> = {},
) {
  const { ledger, actor } = req;
  const operation = operationName(req.action);
  await db.query('UPDATE money.ledgers SET revision=revision+1 WHERE id=$1', [ledger]);
  await db.query(
    `INSERT INTO money.audit_events(ledger_id,actor_id,principal,action,target_id,request_id,redacted_changes)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [ledger, actor, actor, operation, id, req.requestId, changes],
  );
  await saveReceipt(db, req, id, hash, status, body);
}

async function saveReceipt(
  db: PoolClient,
  req: ExpenseRequest,
  id: string,
  hash: Buffer,
  status: number,
  body: unknown,
) {
  const { ledger, actor } = req;
  const operation = operationName(req.action);
  await db.query(
    `INSERT INTO money.idempotency_records(ledger_id,principal,operation,key,request_hash,resource_id,response_status,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [ledger, actor, operation, req.key, hash, id, status, JSON.stringify(body)],
  );
}
