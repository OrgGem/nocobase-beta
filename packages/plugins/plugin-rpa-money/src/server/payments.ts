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
import type { Balances, DebtGroup, DebtItem } from '../../api/types';
import { ExpenseError, uuidPattern } from './split';
import { getExpense, ledgerDate, validateDateRange } from './expense-read';

const paymentInput = z.strictObject({ paid: z.boolean() });
const balanceQuery = z.strictObject({
  from: ledgerDate.optional(),
  to: ledgerDate.optional(),
  subjectId: z
    .union([z.string().regex(uuidPattern).toLowerCase(), z.literal('').transform(() => undefined)])
    .optional(),
});

export async function setPayment(
  db: PoolClient,
  ledger: string,
  actor: string,
  userId: string,
  body: unknown,
  expense: Awaited<ReturnType<typeof getExpense>>,
) {
  const parsed = paymentInput.safeParse(body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_PAYMENT', 'paid');
  const allocation = expense.allocations.find((a) => a.userId === userId);
  if (!allocation) throw new ExpenseError(404, 'NOT_FOUND');
  if (userId === expense.payerId || allocation.amountVnd === '0') throw new ExpenseError(422, 'INELIGIBLE_PAYMENT');
  const { paid } = parsed.data;
  if (allocation.paid === paid) return { changed: false, expense };
  await applyPayments(db, ledger, actor, userId, [expense.id], paid, null);
  return { changed: true, expense: await getExpense(db, ledger, expense.id) };
}

// Called after the ledger and expenses are locked and each share is checked.
export async function applyPayments(
  db: PoolClient,
  ledger: string,
  actor: string,
  debtor: string,
  ids: string[],
  paid: boolean,
  batchId: string | null,
) {
  const updated = await db.query(
    `UPDATE money.allocations SET paid_at=CASE WHEN $4::boolean THEN now() END,
    confirmed_by=CASE WHEN $4 THEN $5::uuid END WHERE ledger_id=$1 AND expense_id=ANY($2::uuid[]) AND person_id=$3
    AND (paid_at IS NOT NULL)<>$4`,
    [ledger, ids, debtor, paid, actor],
  );
  if (updated.rowCount !== ids.length) throw new ExpenseError(409, 'PAYMENT_CONFLICT');
  await db.query(
    'UPDATE money.expenses SET revision=revision+1,updated_at=now() WHERE ledger_id=$1 AND id=ANY($2::uuid[])',
    [ledger, ids],
  );
  await db.query(
    `INSERT INTO money.payment_events(ledger_id,expense_id,debtor_id,payer_id,actor_id,paid,amount_vnd,batch_id)
    SELECT e.ledger_id,e.id,a.person_id,e.payer_id,$4,$5,a.amount_vnd,$6
    FROM money.expenses e JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id
    WHERE e.ledger_id=$1 AND e.id=ANY($2::uuid[]) AND a.person_id=$3`,
    [ledger, ids, debtor, actor, paid, batchId],
  );
}

export async function getBalances(
  db: PoolClient,
  ledger: string,
  actor: string,
  role: string,
  query: unknown,
): Promise<Balances> {
  const parsed = balanceQuery.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY', parsed.error.issues[0]?.path.join('.'));
  const { from, to, subjectId = actor } = parsed.data;
  validateDateRange(from, to);
  if (subjectId !== actor) {
    if (role !== 'admin') throw new ExpenseError(403, 'FORBIDDEN');
    const member = await db.query('SELECT 1 FROM money.memberships WHERE ledger_id=$1 AND person_id=$2', [
      ledger,
      subjectId,
    ]);
    if (!member.rowCount) throw new ExpenseError(404, 'NOT_FOUND');
  }
  const { rows } = await db.query<DebtItem & { outgoing: boolean; counterpartyId: string }>(
    `
    SELECT a.person_id=$2 AS outgoing, CASE WHEN a.person_id=$2 THEN e.payer_id ELSE a.person_id END AS "counterpartyId",
      e.id AS "expenseId",e.revision::float8 AS revision,a.amount_vnd::text AS "amountVnd",
      to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt"
    FROM money.expenses e JOIN money.allocations a ON a.ledger_id=e.ledger_id AND a.expense_id=e.id
    WHERE e.ledger_id=$1 AND e.deleted_at IS NULL AND a.paid_at IS NULL AND a.amount_vnd>0 AND a.person_id<>e.payer_id
    AND (a.person_id=$2 OR e.payer_id=$2)
    AND ($3::date IS NULL OR e.occurred_at>=($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($4::date IS NULL OR e.occurred_at<($4::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    ORDER BY "counterpartyId",e.occurred_at DESC,e.id DESC`,
    [ledger, subjectId, from ?? null, to ?? null],
  );
  const pay = new Map<string, DebtGroup>(),
    receive = new Map<string, DebtGroup>();
  let payable = 0n,
    receivable = 0n;
  for (const { outgoing, counterpartyId, ...item } of rows) {
    const amount = BigInt(item.amountVnd);
    const groups = outgoing ? pay : receive;
    const group = groups.get(counterpartyId) ?? { counterpartyId, totalVnd: '0', items: [] };
    group.totalVnd = (BigInt(group.totalVnd) + amount).toString();
    group.items.push(item);
    groups.set(counterpartyId, group);
    if (outgoing) payable += amount;
    else receivable += amount;
  }
  return {
    subjectId,
    payableVnd: String(payable),
    receivableVnd: String(receivable),
    toPay: [...pay.values()],
    toReceive: [...receive.values()],
  };
}
