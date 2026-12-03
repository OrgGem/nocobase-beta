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
import type { AssignmentPreview, AssignmentConflict, AssignmentResult } from '../../api/types';
import { ExpenseError, uuidPattern } from './split';

const input = z.strictObject({ targetUserId: z.string().regex(uuidPattern).toLowerCase() });

export function assignMember(
  db: PoolClient,
  ledger: string,
  sourceId: string,
  body: unknown,
  apply: false,
): Promise<{ status: number; body: AssignmentPreview; revision: number }>;
export function assignMember(
  db: PoolClient,
  ledger: string,
  sourceId: string,
  body: unknown,
  apply: true,
  ifMatch?: string,
): Promise<{ status: number; body: AssignmentResult; revision?: number }>;
export async function assignMember(
  db: PoolClient,
  ledger: string,
  sourceId: string,
  body: unknown,
  apply: boolean,
  ifMatch?: string,
): Promise<{ status: number; body: AssignmentPreview | AssignmentResult; revision?: number }> {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_MEMBER', 'targetUserId');
  const { targetUserId } = parsed.data;
  const ids = [ledger, sourceId, targetUserId];
  const members = await db.query<{
    id: string;
    temporary: boolean;
    linked: boolean;
    status: string;
    assigned: string | null;
    revision: number;
  }>(
    `SELECT m.person_id AS id,p.is_temporary AS temporary,p.nocobase_user_id IS NOT NULL AS linked,
      m.status,m.assigned_to_id AS assigned,m.revision::float8 AS revision
     FROM money.memberships m JOIN money.people p ON p.id=m.person_id
     WHERE m.ledger_id=$1 AND m.person_id IN ($2,$3) ORDER BY m.person_id ${apply ? 'FOR UPDATE OF m' : ''}`,
    ids,
  );
  const source = members.rows.find((member) => member.id === sourceId);
  const target = members.rows.find((member) => member.id === targetUserId);
  if (!source || !target) throw new ExpenseError(404, 'NOT_FOUND');
  if (source.assigned) throw new ExpenseError(409, 'MEMBER_ALREADY_ASSIGNED');
  if (
    !source.temporary ||
    source.status !== 'active' ||
    target.temporary ||
    !target.linked ||
    target.status !== 'active' ||
    target.assigned
  )
    throw new ExpenseError(422, 'INVALID_MEMBER');
  if (apply && ifMatch && ifMatch !== '"' + source.revision + '"') throw new ExpenseError(412, 'STALE_REVISION');

  const { rows } = await db.query<{
    id: string;
    deleted: boolean;
    amount: string;
    paid: boolean;
    conflict: AssignmentConflict['reason'] | null;
  }>(
    `SELECT e.id,e.deleted_at IS NOT NULL AS deleted,coalesce(s.amount_vnd,0)::text AS amount,s.paid_at IS NOT NULL AS paid,
       CASE WHEN s.pinned_vnd IS NOT NULL AND t.pinned_vnd IS NOT NULL THEN 'both'
            WHEN s.person_id IS NOT NULL AND t.person_id IS NOT NULL THEN 'allocation_overlap'
            WHEN (e.payer_id=$3 AND s.paid_at IS NOT NULL) OR (e.payer_id=$2 AND t.paid_at IS NOT NULL)
              THEN 'paid_self_allocation' END AS conflict
     FROM money.expenses e
     LEFT JOIN money.allocations s ON (s.ledger_id,s.expense_id,s.person_id)=(e.ledger_id,e.id,$2)
     LEFT JOIN money.allocations t ON (t.ledger_id,t.expense_id,t.person_id)=(e.ledger_id,e.id,$3)
     WHERE e.ledger_id=$1 AND (e.payer_id=$2 OR e.creator_id=$2 OR s.person_id IS NOT NULL)
     ORDER BY e.id ${apply ? 'FOR UPDATE OF e' : ''}`,
    ids,
  );
  const conflicts = rows.flatMap((r) => (r.conflict ? [{ expenseId: r.id, reason: r.conflict }] : []));
  const assignment: AssignmentPreview = {
    sourceId,
    targetUserId,
    noteCount: rows.length,
    archivedNoteCount: rows.filter((r) => r.deleted).length,
    affectedExpenseIds: rows.map((r) => r.id),
    allocationTotalVnd: rows.reduce((sum, r) => sum + BigInt(r.amount), 0n).toString(),
    paidAllocationTotalVnd: rows.reduce((sum, r) => sum + (r.paid ? BigInt(r.amount) : 0n), 0n).toString(),
    conflicts,
    canAssign: !conflicts.length,
  };
  if (!apply) return { status: 200, body: assignment, revision: source.revision };
  if (conflicts.length) throw new ExpenseError(409, 'ASSIGNMENT_CONFLICT');
  await db.query('UPDATE money.allocations SET person_id=$3 WHERE ledger_id=$1 AND person_id=$2', ids);
  const updated = await db.query(
    `UPDATE money.expenses SET payer_id=CASE WHEN payer_id=$2 THEN $3 ELSE payer_id END,
       creator_id=CASE WHEN creator_id=$2 THEN $3 ELSE creator_id END,revision=revision+1,updated_at=now()
     WHERE ledger_id=$1 AND id=ANY($4::uuid[])`,
    [...ids, assignment.affectedExpenseIds],
  );
  await db.query(
    `UPDATE money.memberships SET assigned_to_id=$3,status='disabled',revision=revision+1 WHERE ledger_id=$1 AND person_id=$2`,
    ids,
  );
  return { status: 200, body: { assignment, updatedExpenseCount: updated.rowCount } };
}
