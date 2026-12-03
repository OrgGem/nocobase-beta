/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { PoolClient } from 'pg';
import { z } from 'zod/v4';
import { ExpenseError, categorySchema, uuidPattern } from './split';
import type { ExpenseInput } from './split';

interface Allocation {
  userId: string;
  amountVnd: string;
  pinnedVnd: string | null;
  paidAt: Date | null;
  confirmedBy: string | null;
}
interface ExpenseRow {
  id: string;
  creatorId: string;
  payerId: string;
  title: string;
  detail: string;
  occurredAt: Date;
  category: ExpenseInput['category'];
  totalVnd: string;
  mode: ExpenseInput['split']['mode'];
  roundingUnit: 1 | 1000 | 10000;
  fixedPerPersonVnd: string;
  revision: number;
  source: string;
  createdAt: Date;
  updatedAt: Date;
}

const columns = `id, creator_id AS "creatorId", payer_id AS "payerId", title, detail, occurred_at AS "occurredAt",
     category, total_vnd::text AS "totalVnd", split_mode AS mode, rounding_unit AS "roundingUnit",
     fixed_per_person_vnd::text AS "fixedPerPersonVnd", revision::float8 AS revision, source,
     created_at AS "createdAt", updated_at AS "updatedAt"`;

function present(row: ExpenseRow, parts: Allocation[]) {
  const { mode, roundingUnit, fixedPerPersonVnd, ...expense } = row;
  const split =
    mode === 'fixed'
      ? { mode, fixedPerPersonVnd }
      : mode === 'custom'
        ? { mode, amountsVnd: Object.fromEntries(parts.map((p) => [p.userId, p.amountVnd])) }
        : {
            mode,
            roundingUnit,
            pinnedAmountsVnd: Object.fromEntries(
              parts.filter((p) => p.pinnedVnd !== null).map((p) => [p.userId, p.pinnedVnd]),
            ),
          };
  return {
    ...expense,
    split,
    participantIds: parts.map((p) => p.userId),
    allocations: parts.map(({ pinnedVnd, ...part }) => ({ ...part, paid: part.paidAt !== null })),
  };
}

async function hydrate(db: PoolClient, ledger: string, rows: ExpenseRow[]) {
  if (!rows.length) return [];
  const allocations = await db.query<Allocation & { expenseId: string }>(
    `SELECT expense_id AS "expenseId",
    person_id AS "userId", amount_vnd::text AS "amountVnd", pinned_vnd::text AS "pinnedVnd", paid_at AS "paidAt", confirmed_by AS "confirmedBy"
    FROM money.allocations WHERE ledger_id=$1 AND expense_id=ANY($2::uuid[]) ORDER BY expense_id,position`,
    [ledger, rows.map((r) => r.id)],
  );
  const grouped = new Map<string, Allocation[]>(rows.map((r) => [r.id, []]));
  for (const { expenseId, ...allocation } of allocations.rows) grouped.get(expenseId).push(allocation);
  return rows.map((row) => present(row, grouped.get(row.id)));
}

export async function getExpense(db: PoolClient, ledger: string, id: string, lock = false) {
  const { rows } = await db.query<ExpenseRow>(
    `SELECT ${columns} FROM money.expenses
    WHERE ledger_id=$1 AND id=$2 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [ledger, id],
  );
  if (!rows.length) throw new ExpenseError(404, 'NOT_FOUND');
  return (await hydrate(db, ledger, rows))[0];
}

export const ledgerDate = z.iso.date().refine((s) => !s.startsWith('0000'));
export const expenseQuerySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .default('50')
    .transform(Number),
  from: ledgerDate.optional(),
  to: ledgerDate.optional(),
  category: categorySchema.optional(),
  subjectId: z.string().regex(uuidPattern).toLowerCase().optional(),
  includeCreated: z.literal('1').optional(),
  cursor: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
const cursorSchema = z.tuple([
  z.string(),
  z.iso.datetime({ precision: 6 }).refine((s) => !s.startsWith('0000')),
  z.string().regex(uuidPattern),
]);
export function decodeCursor(cursor: string, scope: string) {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new ExpenseError(400, 'INVALID_QUERY', 'cursor');
  }
  const parsed = cursorSchema.safeParse(value);
  if (!parsed.success || parsed.data[0] !== scope) throw new ExpenseError(400, 'INVALID_QUERY', 'cursor');
  return parsed.data;
}

export function validateDateRange(from?: string, to?: string) {
  if (Boolean(from) !== Boolean(to) || (from && from >= to)) throw new ExpenseError(400, 'INVALID_QUERY', 'from');
}

export const expenseFilters = `e.ledger_id=$1 AND e.deleted_at IS NULL
    AND ($2::date IS NULL OR e.occurred_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($3::date IS NULL OR e.occurred_at < ($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($4::text IS NULL OR e.category=$4)
    AND ($5::uuid IS NULL OR e.payer_id=$5 OR ($6::boolean AND e.creator_id=$5) OR EXISTS
      (SELECT 1 FROM money.allocations a WHERE a.ledger_id=e.ledger_id AND a.expense_id=e.id AND a.person_id=$5))`;

export async function listExpenses(db: PoolClient, ledger: string, query: unknown) {
  const parsed = expenseQuerySchema.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY', parsed.error.issues[0]?.path.join('.'));
  const { limit, from, to, subjectId, category, cursor } = parsed.data;
  validateDateRange(from, to);
  const scope = JSON.stringify([
    ledger,
    from ?? null,
    to ?? null,
    category ?? null,
    subjectId ?? null,
    ...(parsed.data.includeCreated ? [true] : []),
  ]);
  const after = cursor ? decodeCursor(cursor, scope) : undefined;
  if (subjectId) {
    const member = await db.query('SELECT 1 FROM money.memberships WHERE ledger_id=$1 AND person_id=$2', [
      ledger,
      subjectId,
    ]);
    if (!member.rowCount) throw new ExpenseError(404, 'NOT_FOUND');
  }
  // PostgreSQL stores microseconds. Keep all six digits in the cursor even though JSON dates use milliseconds.
  const { rows } = await db.query<ExpenseRow & { cursorTime: string }>(
    `SELECT ${columns},
    to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
    FROM money.expenses e WHERE ${expenseFilters}
    AND ($7::timestamptz IS NULL OR (e.occurred_at,e.id)<($7::timestamptz,$8::uuid))
    ORDER BY e.occurred_at DESC,e.id DESC LIMIT $9`,
    [
      ledger,
      from ?? null,
      to ?? null,
      category ?? null,
      subjectId ?? null,
      Boolean(parsed.data.includeCreated),
      after?.[1] ?? null,
      after?.[2] ?? null,
      limit + 1,
    ],
  );
  const last = rows[limit - 1];
  const nextCursor =
    rows.length > limit ? Buffer.from(JSON.stringify([scope, last.cursorTime, last.id])).toString('base64url') : null;
  const page = rows.slice(0, limit).map(({ cursorTime, ...row }) => row);
  return { items: await hydrate(db, ledger, page), nextCursor };
}
