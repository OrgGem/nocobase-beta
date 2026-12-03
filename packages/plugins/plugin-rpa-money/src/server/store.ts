/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import type { Me } from '../../api/types';

export const randomToken = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest();

interface Session extends Me {
  accountId: string;
  createdAt: Date;
}

export interface Flow {
  verifier: string;
  nonce: string;
  issuer: string;
  clientId: string;
  redirectUri: string;
  returnTo: string;
}

export class MoneyStore {
  constructor(private readonly pool: Pool) {}

  async ready() {
    const result = await this.pool.query<{ ready: boolean }>(
      `SELECT current_database() = 'rpa_money'
         AND (SELECT max(version) FROM money.schema_versions) = 2
         AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='money.expenses'::regclass AND conname='expenses_category_v2_check')
         AND has_table_privilege(current_user, 'money.sessions', 'INSERT')
         AND has_table_privilege(current_user, 'money.oidc_transactions', 'DELETE')
         AND has_table_privilege(current_user, 'money.expenses', 'INSERT')
         AND has_column_privilege(current_user, 'money.expenses', 'revision', 'UPDATE')
         AND has_column_privilege(current_user, 'money.expenses', 'deleted_at', 'UPDATE')
         AND has_column_privilege(current_user, 'money.allocations', 'paid_at', 'UPDATE')
         AND has_column_privilege(current_user, 'money.allocations', 'confirmed_by', 'UPDATE')
         AND has_column_privilege(current_user, 'money.memberships', 'assigned_to_id', 'UPDATE')
         AND has_column_privilege(current_user, 'money.memberships', 'status', 'UPDATE')
         AND has_column_privilege(current_user, 'money.allocations', 'person_id', 'UPDATE')
         AND has_column_privilege(current_user, 'money.expenses', 'creator_id', 'UPDATE')
         AND has_table_privilege(current_user, 'money.payment_events', 'INSERT')
         AND has_table_privilege(current_user, 'money.payment_batches', 'INSERT') AND has_table_privilege(current_user,'money.payment_batches','SELECT')
         AND has_table_privilege(current_user, 'money.payment_batch_items', 'INSERT') AND has_table_privilege(current_user,'money.payment_batch_items','SELECT')
         AND has_table_privilege(current_user, 'money.allocations', 'DELETE')
         AND has_table_privilege(current_user, 'money.import_credentials', 'SELECT')
         AND has_table_privilege(current_user, 'money.import_receipts', 'SELECT')
         AND has_table_privilege(current_user, 'money.import_receipts', 'INSERT')
         AND has_table_privilege(current_user,'money.bank_profiles','INSERT')
         AND has_sequence_privilege(current_user,'money.bank_profile_revision','USAGE')
         AND has_column_privilege(current_user,'money.audit_events','recorded_at','SELECT')
         AND has_table_privilege(current_user, 'money.audit_events', 'INSERT')
         AND has_table_privilege(current_user, 'money.idempotency_records', 'INSERT') AS ready`,
    );
    return result.rows[0]?.ready === true;
  }

  async start(state: string, browser: string, flow: Flow) {
    await this.pool.query('DELETE FROM money.oidc_transactions WHERE expires_at <= now()');
    await this.pool.query(
      `INSERT INTO money.oidc_transactions (state_hash,browser_hash,verifier,nonce,issuer,client_id,redirect_uri,return_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        digest(state),
        digest(browser),
        flow.verifier,
        flow.nonce,
        flow.issuer,
        flow.clientId,
        flow.redirectUri,
        flow.returnTo,
      ],
    );
  }

  async consume(state: string, browser: string) {
    const result = await this.pool.query<Flow>(
      `DELETE FROM money.oidc_transactions WHERE state_hash=$1 AND browser_hash=$2 AND expires_at > now()
       RETURNING verifier, nonce, issuer, client_id AS "clientId", redirect_uri AS "redirectUri", return_to AS "returnTo"`,
      [digest(state), digest(browser)],
    );
    return result.rows[0];
  }

  async login(accountId: string, name: string, issuer: string, previous?: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const person = await client.query<{ id: string }>(
        `INSERT INTO money.people (display_name,nocobase_user_id,oidc_issuer) VALUES ($1,$2,$3)
         ON CONFLICT (nocobase_user_id) DO UPDATE SET oidc_issuer=EXCLUDED.oidc_issuer
         WHERE money.people.oidc_issuer IS NULL OR money.people.oidc_issuer=EXCLUDED.oidc_issuer RETURNING id`,
        [Array.from(name).slice(0, 80).join(''), accountId, issuer],
      );
      if (!person.rowCount) throw new Error('Identity binding mismatch');
      const joinLedger = process.env.RPA_MONEY_JOIN_LEDGER_ID;
      if (joinLedger) {
        await client.query('SELECT id FROM money.ledgers WHERE id=$1 FOR UPDATE', [joinLedger]);
        const added = await client.query(
          "INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES($1,$2,'member','pending') ON CONFLICT DO NOTHING",
          [joinLedger, person.rows[0].id],
        );
        if (added.rowCount)
          await client.query('UPDATE money.ledgers SET revision=revision+1 WHERE id=$1', [joinLedger]);
      }
      if (previous)
        await client.query('UPDATE money.sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [
          digest(previous),
        ]);
      const token = randomToken();
      await client.query(
        "INSERT INTO money.sessions (token_hash, person_id, expires_at) VALUES ($1,$2,now()+interval '8 hours')",
        [digest(token), person.rows[0].id],
      );
      await client.query('COMMIT');
      return token;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async session(token: string, issuer: string) {
    const result = await this.pool.query<Session>(
      `SELECT p.id AS "userId", p.display_name AS "displayName", p.nocobase_user_id::text AS "accountId",
              s.created_at AS "createdAt",
              COALESCE((SELECT json_agg(json_build_object('ledgerId',l.id,'ledgerName',l.name,'role',m.role,'status',m.status)
                         ORDER BY l.name,l.id) FROM money.memberships m JOIN money.ledgers l ON l.id=m.ledger_id
                         WHERE m.person_id=p.id), '[]'::json) AS memberships
       FROM money.sessions s JOIN money.people p ON p.id=s.person_id
       WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() AND NOT p.is_temporary AND p.oidc_issuer=$2`,
      [digest(token), issuer],
    );
    return result.rows[0];
  }

  async revoke(token: string) {
    await this.pool.query('UPDATE money.sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [
      digest(token),
    ]);
  }
}
