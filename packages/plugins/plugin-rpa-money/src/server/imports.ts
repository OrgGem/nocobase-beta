/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod/v4';
import { decodeCursor, expenseQuerySchema, validateDateRange } from './expense-read';
import { ExpenseError, splitExpense } from './split';
import type { ImportStatus } from '../../api/types';

const mealInput = z.strictObject({
  externalKey: z.string().regex(/^[a-f0-9]{64}$/),
  occurredAt: z.iso
    .datetime({ offset: true })
    .refine((s) => !s.startsWith('0000') && !/\.\d{7}|[+-](?:1[6-9]|2\d):\d\d$/.test(s)),
  amountVnd: z.string().regex(/^(?:[1-9][0-9]{0,10}|100000000000)$/),
  recipient: z.string().trim().min(1).max(140),
  memo: z.string().trim().max(500).default(''),
});
const hash = (value: string) => createHash('sha256').update(value).digest();

export async function importMeal(
  pool: Pool,
  ledger: string,
  authorization: string,
  key: string,
  body: unknown,
  requestId: string,
) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!bearer) throw new ExpenseError(401, 'IMPORT_UNAUTHENTICATED');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const credential = await db.query<{ ledger_id: string }>(
      "SELECT ledger_id FROM money.import_credentials WHERE token_hash=$1 AND scope='imports:write'",
      [hash(bearer[1])],
    );
    if (!credential.rowCount) throw new ExpenseError(401, 'IMPORT_UNAUTHENTICATED');
    if (credential.rows[0].ledger_id !== ledger) throw new ExpenseError(403, 'FORBIDDEN');
    const parsed = mealInput.safeParse(body);
    if (!parsed.success) throw new ExpenseError(422, 'INVALID_IMPORT');
    const { externalKey, occurredAt, amountVnd, recipient, memo } = parsed.data;
    if (externalKey !== key) throw new ExpenseError(400, 'INVALID_KEY');
    const time = await db.query<{ instant: string; eligible: boolean }>(
      `SELECT
      to_char($1::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS instant,
      $1::timestamptz<=now() AND ($1::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::time
        BETWEEN time '11:30' AND time '14:00' AS eligible`,
      [occurredAt],
    );
    const instant = time.rows[0].instant;
    const fingerprint = hash(JSON.stringify([externalKey, instant, amountVnd, recipient, memo]));
    const book = await db.query<{ meal_import_owner_id: string | null }>(
      'SELECT meal_import_owner_id FROM money.ledgers WHERE id=$1 FOR UPDATE',
      [ledger],
    );
    const previous = await db.query<{ id: string; expense_id: string | null; matches: boolean }>(
      `SELECT id,expense_id,(fingerprint=$3 AND status='posted') AS matches FROM money.import_receipts
       WHERE ledger_id=$1 AND source='vpbank_meal' AND external_key=$2`,
      [ledger, externalKey, fingerprint],
    );
    if (previous.rowCount) {
      const saved = previous.rows[0];
      if (saved.matches) {
        await db.query('COMMIT');
        return {
          status: 200,
          body: { importId: saved.id, expenseId: saved.expense_id, status: 'posted', replayed: true },
        };
      }
      // Commit the redacted warning independently of the HTTP conflict. The original receipt stays immutable.
      await db.query(
        `INSERT INTO money.import_receipts(ledger_id,source,fingerprint,status,failure_code,occurred_at)
        VALUES($1,'vpbank_meal',$2,'review','IMPORT_KEY_CONFLICT',$3) ON CONFLICT DO NOTHING`,
        [ledger, fingerprint, instant],
      );
      await db.query('COMMIT');
      return { status: 409, body: null };
    }
    const owner = book.rows[0]?.meal_import_owner_id;
    if (!time.rows[0].eligible) throw new ExpenseError(422, 'INVALID_MEAL_TIME');
    const eligible = await db.query(
      `SELECT 1 FROM money.memberships m JOIN money.people p ON p.id=m.person_id
      WHERE m.ledger_id=$1 AND m.person_id=$2 AND m.status='active' AND m.role='admin' AND m.assigned_to_id IS NULL
      AND NOT p.is_temporary AND p.nocobase_user_id IS NOT NULL FOR SHARE OF m`,
      [ledger, owner],
    );
    if (!eligible.rowCount) throw new ExpenseError(422, 'IMPORT_OWNER_INVALID');
    const expenseId = randomUUID(),
      importId = randomUUID();
    // Only a collector-sanitized merchant label may enter the shared ledger. The memo stays out of it.
    const title = /^[\p{L}\p{M}][\p{L}\p{M} .&'’-]*$/u.test(recipient) ? 'Ăn trưa · ' + recipient : 'Ăn trưa';
    const [part] = splitExpense({
      payerId: owner,
      title,
      detail: '',
      category: 'Ăn uống',
      occurredAt: instant,
      totalVnd: amountVnd,
      participantIds: [owner],
      split: { mode: 'custom', amountsVnd: { [owner]: amountVnd } },
    });
    await db.query(
      `INSERT INTO money.expenses(ledger_id,id,creator_id,payer_id,title,category,occurred_at,total_vnd,split_mode,source)
      VALUES($1,$2,$3,$3,$4,'Ăn uống',$5,$6,'custom','vpbank_meal')`,
      [ledger, expenseId, owner, title, instant, amountVnd],
    );
    await db.query(
      'INSERT INTO money.allocations(ledger_id,expense_id,person_id,position,amount_vnd) VALUES($1,$2,$3,$4,$5)',
      [ledger, expenseId, part.userId, part.position, part.amountVnd],
    );
    await db.query(
      `INSERT INTO money.import_receipts(id,ledger_id,source,external_key,fingerprint,expense_id,status,occurred_at)
      VALUES($1,$2,'vpbank_meal',$3,$4,$5,'posted',$6)`,
      [importId, ledger, externalKey, fingerprint, expenseId, instant],
    );
    await db.query(
      `INSERT INTO money.audit_events(ledger_id,principal,action,target_id,request_id,redacted_changes)
      VALUES($1,'service:vpbank-meals','import.posted',$2,$3,jsonb_build_object('importId',$4::uuid))`,
      [ledger, expenseId, requestId, importId],
    );
    await db.query('UPDATE money.ledgers SET revision=revision+1 WHERE id=$1', [ledger]);
    await db.query('COMMIT');
    return { status: 201, body: { importId, expenseId, status: 'posted', replayed: false } };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

const listQuery = expenseQuerySchema
  .omit({ subjectId: true, category: true })
  .extend({ status: z.enum(['posted', 'review', 'failed']).optional() });
export async function listImports(db: PoolClient, ledger: string, query: unknown) {
  const parsed = listQuery.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY');
  const { from, to, status, limit, cursor } = parsed.data;
  validateDateRange(from, to);
  const scope = JSON.stringify(['imports', ledger, from ?? null, to ?? null, status ?? null]);
  const after = cursor ? decodeCursor(cursor, scope) : undefined;
  const { rows } = await db.query<ImportStatus>(
    `SELECT id AS "importId",source,expense_id AS "expenseId",status,
    occurred_at AS "occurredAt",to_char(received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "receivedAt",
    CASE WHEN failure_code IN ('IMPORT_KEY_CONFLICT','INVALID_IMPORT','INVALID_MEAL_TIME','IMPORT_OWNER_INVALID') THEN failure_code
         WHEN failure_code IS NOT NULL THEN 'IMPORT_FAILED' END AS "failureCode"
    FROM money.import_receipts WHERE ledger_id=$1 AND ($2::date IS NULL OR received_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($3::date IS NULL OR received_at < ($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($4::text IS NULL OR status=$4) AND ($5::timestamptz IS NULL OR (received_at,id)<($5::timestamptz,$6::uuid))
    ORDER BY received_at DESC,id DESC LIMIT $7`,
    [ledger, from ?? null, to ?? null, status ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1],
  );
  const last = rows[limit - 1];
  return {
    items: rows.slice(0, limit),
    nextCursor:
      rows.length > limit
        ? Buffer.from(JSON.stringify([scope, last.receivedAt, last.importId])).toString('base64url')
        : null,
  };
}
