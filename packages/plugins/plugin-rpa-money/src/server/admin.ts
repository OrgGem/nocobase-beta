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
import { decodeCursor, expenseQuerySchema, validateDateRange } from './expense-read';
import { ExpenseError } from './split';
import type { ExpenseRequest } from './expenses';
import type { MembersPage, AuditEvent } from '../../api/types';

const statusInput = z.strictObject({ status: z.enum(['active', 'disabled']) });
const temporaryInput = z.strictObject({ displayName: z.string().trim().min(1).max(80) });
export async function editMember(db: PoolClient, req: ExpenseRequest) {
  const temporary = req.action === 'createTemporaryMember';
  const id = temporary ? randomUUID() : req.memberId;
  if (temporary) {
    const parsed = temporaryInput.safeParse(req.body);
    if (!parsed.success) throw new ExpenseError(422, 'INVALID_MEMBER');
    await db.query('INSERT INTO money.people(id,display_name,is_temporary) VALUES($1,$2,true)', [
      id,
      parsed.data.displayName,
    ]);
    await db.query("INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES($1,$2,'member','active')", [
      req.ledger,
      id,
    ]);
  } else {
    const parsed = statusInput.safeParse(req.body);
    if (!parsed.success) throw new ExpenseError(422, 'INVALID_MEMBER');
    const { rows } = await db.query<{
      role: string;
      temporary: boolean;
      linked: boolean;
      revision: string;
      status: string;
    }>(
      `SELECT m.role,p.is_temporary AS temporary,p.nocobase_user_id IS NOT NULL AS linked,m.revision::text,m.status FROM money.memberships m JOIN money.people p ON p.id=m.person_id WHERE m.ledger_id=$1 AND m.person_id=$2 FOR UPDATE OF m`,
      [req.ledger, id],
    );
    const current = rows[0];
    if (!current) throw new ExpenseError(404, 'NOT_FOUND');
    if (current.role === 'admin' || current.temporary || !current.linked) throw new ExpenseError(422, 'INVALID_MEMBER');
    if (req.ifMatch !== '"' + current.revision + '"') throw new ExpenseError(412, 'STALE_REVISION');
    if (current.status !== parsed.data.status) {
      await db.query('UPDATE money.memberships SET status=$3,revision=revision+1 WHERE ledger_id=$1 AND person_id=$2', [
        req.ledger,
        id,
        parsed.data.status,
      ]);
      if (parsed.data.status === 'disabled')
        await db.query('UPDATE money.sessions SET revoked_at=now() WHERE person_id=$1 AND revoked_at IS NULL', [id]);
    }
  }
  const { rows } = await db.query<MembersPage['items'][number]>(
    `SELECT m.person_id AS "userId",p.display_name AS "displayName",m.role,m.status,p.is_temporary AS "isTemporary",m.assigned_to_id AS "assignedToUserId",m.revision::float8 AS revision FROM money.memberships m JOIN money.people p ON p.id=m.person_id WHERE m.ledger_id=$1 AND m.person_id=$2`,
    [req.ledger, id],
  );
  return { id, status: temporary ? 201 : 200, body: rows[0], revision: rows[0].revision };
}

const auditQuery = expenseQuerySchema.pick({ cursor: true, limit: true, from: true, to: true });
export async function listAudit(db: PoolClient, ledger: string, query: unknown) {
  const parsed = auditQuery.safeParse(query);
  if (!parsed.success) throw new ExpenseError(400, 'INVALID_QUERY');
  const { from, to, limit, cursor } = parsed.data;
  validateDateRange(from, to);
  const scope = JSON.stringify(['audit', ledger, from ?? null, to ?? null]),
    after = cursor ? decodeCursor(cursor, scope) : undefined;
  const { rows } = await db.query<AuditEvent>(
    `SELECT id,actor_id AS "actorId",action,target_id AS "targetId",request_id AS "requestId",
    to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt"
    FROM money.audit_events WHERE ledger_id=$1 AND ($2::date IS NULL OR recorded_at>=($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    AND ($3::date IS NULL OR recorded_at<($3::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')) AND ($4::timestamptz IS NULL OR (recorded_at,id)<($4::timestamptz,$5::uuid))
    ORDER BY recorded_at DESC,id DESC LIMIT $6`,
    [ledger, from ?? null, to ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1],
  );
  const last = rows[limit - 1];
  return {
    items: rows.slice(0, limit),
    nextCursor:
      rows.length > limit ? Buffer.from(JSON.stringify([scope, last.occurredAt, last.id])).toString('base64url') : null,
  };
}
