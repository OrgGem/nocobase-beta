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
import type { Report, ReportMetrics, ExpenseInput } from '../../api/types';
import { ledgerDate, validateDateRange } from './expense-read';
import { ExpenseError, uuidPattern } from './split';

const querySchema = z.strictObject({
  from: ledgerDate,
  to: ledgerDate,
  subjectId: z.union([z.string().regex(uuidPattern).toLowerCase(), z.literal('')]).optional(),
});
export async function getReport(
  db: PoolClient,
  ledger: string,
  actor: string,
  role: string,
  query: unknown,
): Promise<Report> {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY');
  const { from, to } = parsed.data,
    subjectId = parsed.data.subjectId || null;
  validateDateRange(from, to);
  if (Date.parse(to) - Date.parse(from) > 366 * 86400000) throw new ExpenseError(400, 'INVALID_QUERY', 'to');
  if (subjectId && subjectId !== actor) {
    if (role !== 'admin') throw new ExpenseError(403, 'FORBIDDEN');
    if (
      !(await db.query('SELECT 1 FROM money.memberships WHERE ledger_id=$1 AND person_id=$2', [ledger, subjectId]))
        .rowCount
    )
      throw new ExpenseError(404, 'NOT_FOUND');
  }
  // Reduce allocations to one row per expense before totaling the ledger, days and categories.
  const { rows } = await db.query<ReportMetrics & { day: string | null; category: ExpenseInput['category'] | null }>(
    `
    WITH per_expense AS (
      SELECT e.id,(e.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,e.category,e.total_vnd AS total,
        SUM(a.amount_vnd) FILTER (WHERE $4::uuid IS NULL OR a.person_id=$4) AS allocated,
        CASE WHEN $4 IS NULL OR e.payer_id=$4 THEN e.total_vnd ELSE 0 END AS advanced,
        SUM(a.amount_vnd) FILTER (WHERE a.paid_at IS NOT NULL AND a.person_id<>e.payer_id
          AND ($4 IS NULL OR a.person_id=$4 OR e.payer_id=$4)) AS confirmed,
        SUM(a.amount_vnd) FILTER (WHERE a.paid_at IS NULL AND a.person_id<>e.payer_id AND a.person_id=$4) AS payable,
        SUM(a.amount_vnd) FILTER (WHERE a.paid_at IS NULL AND a.person_id<>e.payer_id AND e.payer_id=$4) AS receivable
      FROM money.expenses e JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id
      WHERE e.ledger_id=$1 AND e.deleted_at IS NULL
        AND e.occurred_at>=($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND e.occurred_at<($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      GROUP BY e.id HAVING $4 IS NULL OR e.payer_id=$4 OR bool_or(a.person_id=$4)
    )
    SELECT to_char(day,'YYYY-MM-DD') AS day,category,
      coalesce(sum(total),0)::text AS "expenseTotalVnd",coalesce(sum(allocated),0)::text AS "allocatedVnd",
      coalesce(sum(advanced),0)::text AS "advancedVnd",coalesce(sum(confirmed),0)::text AS "confirmedVnd",
      CASE WHEN $4 IS NOT NULL THEN coalesce(sum(payable),0)::text END AS "payableVnd",
      CASE WHEN $4 IS NOT NULL THEN coalesce(sum(receivable),0)::text END AS "receivableVnd"
    FROM per_expense GROUP BY GROUPING SETS ((),(day),(category)) ORDER BY day NULLS FIRST,category NULLS FIRST`,
    [ledger, from, to, subjectId],
  );
  const [{ day: grandDay, category: grandCategory, ...total }, ...breakdown] = rows;
  const report: Report = { fromDate: from, toDate: to, subjectId, ...total, byDay: [], byCategory: [] };
  for (const { day, category, ...metrics } of breakdown) {
    if (day) report.byDay.push({ date: day, ...metrics });
    else report.byCategory.push({ category, ...metrics });
  }
  return report;
}
