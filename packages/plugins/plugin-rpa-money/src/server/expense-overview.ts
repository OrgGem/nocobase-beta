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
import { expenseFilters, expenseQuerySchema, validateDateRange } from './expense-read';
import { ExpenseError } from './split';

const querySchema = expenseQuerySchema.omit({ limit: true, cursor: true }).extend({
  view: z.enum(['calendar', 'summary', 'pay', 'receive']),
});

export async function expenseOverview(db: PoolClient, ledger: string, actor: string, query: unknown) {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY');
  const { view, from, to, subjectId, category, includeCreated } = parsed.data;
  validateDateRange(from, to);
  if (view === 'calendar') {
    const { rows } = await db.query<{ day: string; paid: number; unpaid: number }>(
      `SELECT to_char(e.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS day,
        count(*) FILTER (WHERE a.amount_vnd>0 AND (e.payer_id=$2 OR a.paid_at IS NOT NULL))::int AS paid,
        count(*) FILTER (WHERE a.amount_vnd>0 AND e.payer_id<>$2 AND a.paid_at IS NULL)::int AS unpaid
      FROM money.expenses e LEFT JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id AND a.person_id=$2
      WHERE e.ledger_id=$1 AND e.deleted_at IS NULL GROUP BY 1 ORDER BY 1`,
      [ledger, actor],
    );
    return { first: rows[0]?.day, last: rows[rows.length - 1]?.day, days: rows.filter((r) => r.paid || r.unpaid) };
  }
  const args = [ledger, from ?? null, to ?? null, category ?? null, subjectId ?? null, Boolean(includeCreated), actor];
  const source = `FROM money.expenses e JOIN money.allocations s ON s.ledger_id=e.ledger_id AND s.expense_id=e.id
    WHERE ${expenseFilters}`;
  if (view === 'summary') {
    const { rows } = await db.query(
      `SELECT count(DISTINCT e.id)::int AS count,
        coalesce(sum(s.amount_vnd) FILTER (WHERE $5::uuid IS NULL OR s.person_id=$5),0)::text AS total,
        coalesce(sum(s.amount_vnd) FILTER (WHERE ($5::uuid IS NULL OR s.person_id=$5) AND (s.paid_at IS NOT NULL OR s.person_id=e.payer_id)),0)::text AS paid,
        coalesce(sum(s.amount_vnd) FILTER (WHERE s.paid_at IS NULL AND s.person_id=$7 AND e.payer_id<>$7),0)::text AS pay,
        coalesce(sum(s.amount_vnd) FILTER (WHERE s.paid_at IS NULL AND s.person_id<>$7 AND e.payer_id=$7),0)::text AS receive
      ${source}`,
      args,
    );
    return rows[0];
  }
  const { rows } = await db.query(
    `SELECT e.id AS "noteId", e.title, to_char(e.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS date,
      s.amount_vnd::text AS amount, CASE WHEN s.person_id=$7 THEN e.payer_id ELSE s.person_id END AS "userId"
    ${source} AND s.paid_at IS NULL AND s.amount_vnd>0 AND s.person_id<>e.payer_id
      AND ${view === 'pay' ? 's.person_id=$7' : 'e.payer_id=$7'}
    ORDER BY "userId", date, e.id`,
    args,
  );
  return { items: rows };
}
