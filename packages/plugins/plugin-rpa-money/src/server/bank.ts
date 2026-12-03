/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { z } from 'zod/v4';
import { ExpenseError, uuidPattern } from './split';
import { ledgerDate, validateDateRange } from './expense-read';
import type { ExpenseRequest } from './expenses';
import type { BankProfile } from '../../api/types';

const key = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);
const ringSchema = z.strictObject({
  active: z.string().regex(/^[\w-]{1,32}$/),
  keys: z.record(z.string(), key),
  fingerprintKey: key,
});
function keyring() {
  const ring = ringSchema.parse(
    JSON.parse(readFileSync(process.env.RPA_MONEY_BANK_KEY_FILE || '/run/secrets/rpa-money-bank-keys.json', 'utf8')),
  );
  if (!ring.keys[ring.active]) throw new ExpenseError(503, 'UNAVAILABLE');
  return ring;
}
export function profileHash(payload: string) {
  return createHmac('sha256', Buffer.from(keyring().fingerprintKey, 'base64')).update(payload).digest();
}
const profileInput = z.strictObject({
  bankBin: z.string().regex(/^\d{6}$/),
  accountNumber: z.string().regex(/^\d{4,34}$/),
});
const qrInput = z.strictObject({
  creditorId: z.string().regex(uuidPattern).toLowerCase(),
  fromDate: ledgerDate,
  toDate: ledgerDate,
  expectedTotalVnd: z.string().regex(/^(?:0|[1-9]\d{0,30})$/),
  expectedProfileRevision: z.number().int().positive().optional(),
});
interface Row {
  bank_bin: string;
  encrypted_account: Buffer;
  key_version: string;
  revision: number;
  updated_at: Date;
}
async function lookup(db: PoolClient, ledger: string, owner: string) {
  return (
    await db.query<Row>(
      'SELECT bank_bin,encrypted_account,key_version,revision::float8 AS revision,updated_at FROM money.bank_profiles WHERE ledger_id=$1 AND owner_id=$2',
      [ledger, owner],
    )
  ).rows[0];
}
function account(row: Row, ledger: string, owner: string) {
  const data = row.encrypted_account;
  const secret = keyring().keys[row.key_version];
  if (!secret) throw new ExpenseError(503, 'UNAVAILABLE');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'base64'), data.subarray(0, 12));
  cipher.setAAD(Buffer.from([ledger, owner, row.bank_bin, row.revision, row.key_version].join('/')));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
}
function masked(row: Row, ledger: string, owner: string): BankProfile {
  const value = account(row, ledger, owner);
  return {
    ownerId: owner,
    bankBin: row.bank_bin,
    maskedAccountNumber: '••••' + value.slice(-Math.min(4, value.length - 2)),
    revision: row.revision,
    updatedAt: row.updated_at.toISOString(),
  };
}
export async function getProfile(db: PoolClient, req: ExpenseRequest) {
  const row = await lookup(db, req.ledger, req.actor);
  if (!row) throw new ExpenseError(404, 'BANK_PROFILE_MISSING');
  return { body: masked(row, req.ledger, req.actor), revision: row.revision, status: 200 };
}
export async function writeProfile(db: PoolClient, req: ExpenseRequest) {
  const { ledger, actor, ifMatch, ifNoneMatch } = req;
  const row = await lookup(db, ledger, actor);
  if (!ifMatch && !ifNoneMatch) throw new ExpenseError(428, 'PRECONDITION_REQUIRED');
  if (
    (ifMatch && ifNoneMatch) ||
    (ifNoneMatch && ifNoneMatch !== '*') ||
    (ifMatch && !/^"[1-9]\d*"$/.test(ifMatch)) ||
    (req.action === 'deleteProfile' && ifNoneMatch)
  )
    throw new ExpenseError(400, 'INVALID_REVISION');
  if ((ifNoneMatch && row) || (ifMatch && (!row || ifMatch !== '"' + row.revision + '"')))
    throw new ExpenseError(412, 'STALE_REVISION');
  if (req.action === 'deleteProfile') {
    await db.query('DELETE FROM money.bank_profiles WHERE ledger_id=$1 AND owner_id=$2', [ledger, actor]);
    return { status: 204, body: null };
  }
  const parsed = profileInput.safeParse(req.body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_PROFILE');
  const { bankBin, accountNumber } = parsed.data,
    ring = keyring();
  const revision = (
    await db.query<{ revision: string }>("SELECT nextval('money.bank_profile_revision')::text AS revision")
  ).rows[0].revision;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(ring.keys[ring.active], 'base64'), iv);
  cipher.setAAD(Buffer.from([ledger, actor, bankBin, revision, ring.active].join('/')));
  const encrypted = Buffer.concat([cipher.update(accountNumber, 'utf8'), cipher.final()]);
  await db.query(
    `INSERT INTO money.bank_profiles(ledger_id,owner_id,bank_bin,encrypted_account,key_version,revision)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(ledger_id,owner_id) DO UPDATE SET bank_bin=excluded.bank_bin,encrypted_account=excluded.encrypted_account,key_version=excluded.key_version,revision=excluded.revision,updated_at=now()`,
    [ledger, actor, bankBin, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), ring.active, revision],
  );
  return { ...(await getProfile(db, req)), status: row ? 200 : 201 };
}

function tlv(tag: string, value: string) {
  return tag + String(value.length).padStart(2, '0') + value;
}
export function vietQr(bin: string, number: string, amount: string) {
  const merchant = tlv('00', 'A000000727') + tlv('01', tlv('00', bin) + tlv('01', number)) + tlv('02', 'QRIBFTTA');
  const data = '000201010212' + tlv('38', merchant) + '5303704' + tlv('54', amount) + '5802VN6304';
  let crc = 0xffff;
  for (const char of data) {
    crc ^= char.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return data + crc.toString(16).toUpperCase().padStart(4, '0');
}
export async function quoteQr(db: PoolClient, req: ExpenseRequest) {
  if (process.env.RPA_MONEY_QR_ENABLED === 'false') throw new ExpenseError(503, 'QR_DISABLED');
  const parsed = qrInput.safeParse(req.body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_QUERY');
  const { creditorId, fromDate, toDate, expectedTotalVnd, expectedProfileRevision } = parsed.data;
  validateDateRange(fromDate, toDate);
  const { rows } = await db.query<{ total: string }>(
    `SELECT coalesce(sum(a.amount_vnd),0)::text AS total
    FROM money.allocations a JOIN money.expenses e ON (e.ledger_id,e.id)=(a.ledger_id,a.expense_id)
    WHERE e.ledger_id=$1 AND a.person_id=$2 AND e.payer_id=$3 AND a.person_id<>e.payer_id AND e.deleted_at IS NULL AND a.paid_at IS NULL
    AND e.occurred_at>=($4::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AND e.occurred_at<($5::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')`,
    [req.ledger, req.actor, creditorId, fromDate, toDate],
  );
  const total = rows[0].total;
  if (total === '0' || total !== expectedTotalVnd) throw new ExpenseError(409, 'STALE_QUOTE');
  if (total.length > 13) throw new ExpenseError(422, 'QR_AMOUNT_LIMIT');
  const row = await lookup(db, req.ledger, creditorId);
  if (!row) throw new ExpenseError(404, 'BANK_PROFILE_MISSING');
  if (expectedProfileRevision !== undefined && expectedProfileRevision !== row.revision)
    throw new ExpenseError(409, 'STALE_QUOTE');
  return {
    status: 200,
    body: {
      creditorId,
      totalVnd: total,
      profileRevision: row.revision,
      vietQrPayload: vietQr(row.bank_bin, account(row, req.ledger, creditorId), total),
      expiresAt: new Date(Date.now() + 120000).toISOString(),
      nameVerified: false,
    },
  };
}
