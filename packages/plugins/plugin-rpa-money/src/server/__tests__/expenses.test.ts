/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import Koa from 'koa';
import bodyParser from 'koa-bodyparser';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExpenseService } from '../expenses';
import { moneyHttp } from '../http';
import { oidcClient } from '../oidc';
import { parseExpense, splitExpense } from '../split';
import { MoneyStore } from '../store';
const collectorDir = join(__dirname, '../../../../../../docker/production-ha/rpa-money');
const collectorPath = join(collectorDir, 'collector.mjs');
const fixturePath = join(collectorDir, 'fixtures/vpbank.json');

const base = '/api/rpa-money/v1';
const settings = { origin: 'https://test.example', issuer: 'https://issuer.example', clientId: 'test', secret: 'test' };
function input(ids: string[]) {
  return {
    payerId: ids[0],
    title: 'Bữa trưa',
    category: 'Ăn uống' as const,
    detail: '',
    occurredAt: '2026-12-03T12:00:00+07:00',
    totalVnd: '100500',
    participantIds: ids,
    split: { mode: 'equal' as const, roundingUnit: 1000 as const, pinnedAmountsVnd: { [ids[0]]: '20000' } },
  };
}
it('validates integer VND, ordered membership, time offsets and rounding at the supported limits', () => {
  const ids = Array.from({ length: 200 }, () => randomUUID());
  const valid = { ...input(ids), totalVnd: '100000000000' };
  expect(splitExpense(parseExpense(valid, false)).reduce((sum, p) => sum + BigInt(p.amountVnd), 0n)).toBe(
    100000000000n,
  );
  for (const edit of [
    { totalVnd: '100000000001' },
    { totalVnd: '0' },
    { totalVnd: '01' },
    { totalVnd: '12.5' },
    { occurredAt: '2026-12-03T12:00:00' },
    { participantIds: [ids[0], ids[0].toUpperCase()] },
    { participantIds: [...ids, randomUUID()] },
  ])
    expect(() => parseExpense({ ...valid, ...edit }, false)).toThrow('INVALID_EXPENSE');
  expect(
    splitExpense(parseExpense({ ...input([ids[0]]), split: { mode: 'equal', roundingUnit: 10000 } }, false))[0]
      .amountVnd,
  ).toBe('100500');
});

const url = process.env.RPA_MONEY_TEST_DB_URL;
describe.skipIf(!url)('expense HTTP API with backend PostgreSQL permissions', () => {
  const admin = new Pool({ connectionString: url });
  const db = new Pool({ connectionString: url, options: '-c role=rpa_money_backend' });
  const store = new MoneyStore(admin);
  const expenses = new ExpenseService(db);
  const app = new Koa();
  app.use(bodyParser());
  app.use(
    moneyHttp(
      () => ({
        ...settings,
        expenses,
        store,
        oidc: oidcClient(settings, store),
        account: async () => ({ name: 'Fixture', passwordChangedAt: 0 }),
      }),
      (key) => key,
    ),
  );
  const http = request(app.callback());
  const ledger = randomUUID();
  const path = base + '/ledgers/' + ledger;
  const people: string[] = [];
  const headers: Record<string, string>[] = [];
  beforeAll(async () => {
    const marker = await admin.query("SELECT to_regclass('public.rpa_money_disposable_test') AS fixture");
    if (!marker.rows[0].fixture) throw new Error('Missing disposable test marker');
    expect((await db.query('SELECT current_user')).rows[0].current_user).toBe('rpa_money_backend');
    await admin.query("INSERT INTO money.ledgers(id,name) VALUES($1,'Fixture')", [ledger]);
    for (const role of ['member', 'member', 'admin', 'outsider']) {
      const account = BigInt('0x' + randomUUID().replace(/-/g, '').slice(0, 15)).toString();
      const token = await store.login(account, role, settings.issuer);
      const session = await store.session(token, settings.issuer);
      people.push(session.userId);
      if (role !== 'outsider')
        await admin.query("INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES($1,$2,$3,'active')", [
          ledger,
          session.userId,
          role,
        ]);
      const cookie = '__Host-rpa_session=' + token;
      const csrf = await http
        .get(base + '/auth/csrf')
        .set('Cookie', cookie)
        .expect(200);
      headers.push({ Cookie: cookie, Origin: settings.origin, 'X-CSRF-Token': csrf.body.token });
    }
  });
  afterAll(async () => {
    await db.end();
    await admin.end();
  });
  const preview = (body: object) =>
    http
      .post(path + '/expenses/split-preview')
      .set(headers[0])
      .send(body);
  const create = (id: string, body: object, key: string = randomUUID()) =>
    http
      .post(path + '/expenses')
      .set(headers[0])
      .set('Idempotency-Key', key)
      .send({ ...body, id });
  const update = (id: string, body: object, rev: number, actor = 0, key: string = randomUUID()) =>
    http
      .put(path + '/expenses/' + id)
      .set(headers[actor])
      .set('If-Match', '"' + rev + '"')
      .set('Idempotency-Key', key)
      .send(body);
  it('checks session, CSRF and ledger membership and paginates the directory', async () => {
    await http.get(path + '/members').expect(401);
    await http
      .get(path + '/members')
      .set(headers[3])
      .expect(404);
    const first = await http
      .get(path + '/members?limit=2')
      .set(headers[0])
      .expect(200);
    const last = await http
      .get(path + '/members')
      .query({ limit: 2, cursor: first.body.nextCursor })
      .set(headers[0])
      .expect(200);
    expect([...first.body.items, ...last.body.items].map((p) => p.userId).sort()).toEqual(people.slice(0, 3).sort());
    await http
      .post(path + '/expenses/split-preview')
      .set('Cookie', headers[0].Cookie)
      .send(input(people.slice(0, 3)))
      .expect(403);
    await preview(input(people)).expect(422);
  });
  it('persists both historical categories and keeps their filters and report totals distinct', async () => {
    const range = { from: '2022-04-01', to: '2022-04-02' };
    for (const category of ['Bia', 'Sinh nhật']) {
      const id = randomUUID();
      await create(id, { ...input(people.slice(0, 2)), category, occurredAt: '2022-04-01T12:00:00+07:00' }).expect(201);
      const list = await http
        .get(path + '/expenses')
        .set(headers[0])
        .query({ ...range, category })
        .expect(200);
      expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([id]);
    }
    const report = await http
      .get(path + '/reports/summary')
      .set(headers[2])
      .query(range)
      .expect(200);
    expect(report.body.byCategory).toEqual(
      expect.arrayContaining(
        ['Bia', 'Sinh nhật'].map((category) => expect.objectContaining({ category, expenseTotalVnd: '100500' })),
      ),
    );
    const overview = path + '/reports/expense-overview';
    await http.get(overview).query({ view: 'summary' }).set(headers[3]).expect(404);
    const totals = await http
      .get(overview)
      .set(headers[0])
      .query({ view: 'summary', ...range })
      .expect(200);
    expect(totals.body).toMatchObject({ count: 2, total: '201000', paid: '40000', receive: '161000', pay: '0' });
    const debts = await http
      .get(overview)
      .set(headers[1])
      .query({ view: 'pay', ...range, category: 'Bia' })
      .expect(200);
    expect(debts.body.items).toHaveLength(1);
    expect(debts.body.items[0]).toMatchObject({ amount: '80500', userId: people[0], date: range.from });
    const calendar = await http.get(overview).set(headers[1]).query({ view: 'calendar' }).expect(200);
    expect(calendar.body.days).toContainEqual({ day: range.from, paid: 0, unpaid: 2 });
  });
  async function temporary() {
    const id = randomUUID();
    await admin.query("INSERT INTO money.people(id,display_name,is_temporary) VALUES($1,'Temporary',true)", [id]);
    await admin.query(
      "INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES($1,$2,'member','active')",
      [ledger, id],
    );
    return id;
  }
  function assignment(source: string, targetUserId: string, apply = false, actor = 2, key: string = randomUUID()) {
    return http
      .post(path + '/members/' + source + (apply ? '/assignment' : '/assignment-preview'))
      .set(headers[actor])
      .set('Idempotency-Key', key)
      .send({ targetUserId });
  }
  it('rejects assignment collisions including archived pins, and rechecks the preview after an edit', async () => {
    const src = await temporary(),
      target = people[1],
      id = randomUUID();
    const initial = {
      ...input([src]),
      payerId: people[0],
      split: { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: {} },
    };
    await create(id, initial).expect(201);
    await assignment(src, target, false, 0).expect(403);
    await assignment(src, target, true, 0).expect(403);
    await assignment(src, people[3]).expect(404);
    await assignment(src, src).expect(422);
    expect((await assignment(src, target).expect(200)).body.canAssign).toBe(true);
    const overlap = {
      ...initial,
      participantIds: [src, target],
      split: { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: { [src]: '50000', [target]: '50500' } },
    };
    await update(id, overlap, 1).expect(200);
    await http
      .delete(path + '/expenses/' + id)
      .set(headers[0])
      .set('If-Match', '"2"')
      .set('Idempotency-Key', randomUUID())
      .expect(204);
    const preview = (await assignment(src, target).expect(200)).body;
    expect(preview).toMatchObject({
      noteCount: 1,
      archivedNoteCount: 1,
      affectedExpenseIds: [id],
      allocationTotalVnd: '50000',
      paidAllocationTotalVnd: '0',
      canAssign: false,
      conflicts: [{ expenseId: id, reason: 'both' }],
    });
    expect((await assignment(src, target, true).expect(409)).body.code).toBe('ASSIGNMENT_CONFLICT');
    expect((await assignment(src, target).expect(200)).body).toEqual(preview);
    expect((await admin.query('SELECT revision::int FROM money.expenses WHERE id=$1', [id])).rows[0].revision).toBe(3);
  });
  it('reassigns active and deleted expenses, keeps payment evidence and returns one result on retries', async () => {
    const src = await temporary(),
      target = people[2],
      paidId = randomUUID(),
      archivedId = randomUUID();
    const baseInput = {
      ...input([src]),
      payerId: people[0],
      split: { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: { [src]: '100500' } },
    };
    await create(paidId, baseInput).expect(201);
    const paid = (
      await http
        .post(path + '/payment-batches')
        .set(headers[2])
        .set('Idempotency-Key', randomUUID())
        .send({ debtorId: src, items: [{ expenseId: paidId, revision: 1 }] })
        .expect(201)
    ).body;
    const get = async () =>
      (
        await http
          .get(path + '/expenses/' + paidId)
          .set(headers[0])
          .expect(200)
      ).body;
    const before = await get();
    const self = (await assignment(src, people[0]).expect(200)).body;
    expect(self.conflicts).toEqual([{ expenseId: paidId, reason: 'paid_self_allocation' }]);
    await assignment(src, people[0], true).expect(409);
    await create(archivedId, {
      ...input([people[2]]),
      payerId: src,
      split: { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: {} },
    }).expect(201);
    await http
      .delete(path + '/expenses/' + archivedId)
      .set(headers[2])
      .set('If-Match', '"1"')
      .set('Idempotency-Key', randomUUID())
      .expect(204);
    const quoted = await assignment(src, target).expect(200);
    expect(quoted.body).toMatchObject({
      canAssign: true,
      noteCount: 2,
      archivedNoteCount: 1,
      allocationTotalVnd: '100500',
      paidAllocationTotalVnd: '100500',
    });
    await assignment(src, target, true).set('If-Match', '"99"').expect(412);
    const key = randomUUID();
    const go = () => assignment(src, target, true, 2, key).set('If-Match', quoted.headers.etag).expect(200);
    const [a, b] = await Promise.all([go(), go()]);
    expect(a.body).toEqual({ assignment: quoted.body, updatedExpenseCount: 2 });
    expect(b.body).toEqual(a.body);
    await assignment(src, target, true).expect(409);
    await assignment(src, people[0], true, 2, key).set('If-Match', quoted.headers.etag).expect(409);
    const after = await get();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.allocations).toEqual([{ ...before.allocations[0], userId: target }]);
    expect(after.split.pinnedAmountsVnd).toEqual({ [target]: '100500' });
    expect(
      (
        await admin.query(
          'SELECT payer_id,revision::int,deleted_at IS NOT NULL AS deleted FROM money.expenses WHERE id=$1',
          [archivedId],
        )
      ).rows[0],
    ).toEqual({ payer_id: target, revision: 3, deleted: true });
    const history = await http
      .get(path + '/payment-batches')
      .query({ subjectId: target })
      .set(headers[2])
      .expect(200);
    expect(history.body.items).toContainEqual(paid);
    expect(
      (await admin.query('SELECT debtor_id,actor_id FROM money.payment_events WHERE batch_id=$1', [paid.id])).rows,
    ).toEqual([{ debtor_id: src, actor_id: people[2] }]);
    expect(
      (
        await admin.query(
          "SELECT redacted_changes FROM money.audit_events WHERE action='member.assign' AND target_id=$1",
          [src],
        )
      ).rows,
    ).toEqual([{ redacted_changes: { sourceId: src, targetUserId: target } }]);
    await create(randomUUID(), baseInput).expect(422);
  });
  it('serializes assignment with an expense edit that adds the target as a second participant', async () => {
    const src = await temporary(),
      target = people[1],
      id = randomUUID();
    const body = {
      ...input([src]),
      payerId: people[0],
      split: { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: {} },
    };
    await create(id, body).expect(201);
    const [assigned, edit] = await Promise.all([
      assignment(src, target, true),
      update(id, { ...body, participantIds: [src, target] }, 1),
    ]);
    expect([
      [200, 412],
      [409, 200],
    ]).toContainEqual([assigned.status, edit.status]);
    const current = (await http.get(path + '/expenses/' + id).set(headers[0])).body;
    expect(current.revision).toBe(2);
    expect(current.participantIds).toEqual(assigned.status === 200 ? [target] : [src, target]);
  });
  it('previews and saves identical ordered amounts for equal, fixed and custom splits', async () => {
    const ids = people.slice(0, 3);
    const basic = input(ids);
    for (const [body, expected] of [
      [basic, ['20000', '40500', '40000']],
      [{ ...basic, totalVnd: '9000', split: { mode: 'fixed', fixedPerPersonVnd: '3000' } }, ['3000', '3000', '3000']],
      [
        { ...basic, split: { mode: 'custom', amountsVnd: { [ids[0]]: '0', [ids[1]]: '500', [ids[2]]: '100000' } } },
        ['0', '500', '100000'],
      ],
    ] as const) {
      const quoted = await preview(body).expect(200);
      const created = await create(randomUUID(), body).expect(201);
      expect(quoted.body.allocations).toEqual(ids.map((userId, i) => ({ userId, amountVnd: expected[i] })));
      expect(created.body.allocations.map(({ userId, amountVnd }) => ({ userId, amountVnd }))).toEqual(
        quoted.body.allocations,
      );
      expect(created.body.occurredAt).toBe('2026-12-03T05:00:00.000Z');
      const stored = await http
        .get(path + '/expenses/' + created.body.id)
        .set(headers[1])
        .expect(200);
      expect(stored.body).toEqual(created.body);
    }
    for (const split of [
      { mode: 'fixed', fixedPerPersonVnd: '1' },
      { mode: 'custom', amountsVnd: {} },
      { mode: 'equal', roundingUnit: 1, pinnedAmountsVnd: { [ids[0]]: '100501' } },
    ])
      await preview({ ...basic, split }).expect(422);
  });
  it('serializes retries and revision conflicts and rechecks permissions on replay', async () => {
    const body = { ...input(people.slice(0, 3)), payerId: people[1] };
    const id = randomUUID(),
      key = randomUUID();
    const a = await Promise.all([create(id, body, key), create(id, body, key)]);
    expect(a.map((r) => r.status)).toEqual([201, 201]);
    expect(a[0].body).toEqual(a[1].body);
    expect(a[0].headers.etag).toBe('"1"');
    await create(id, { ...body, title: 'Khác' }, key).expect(409);
    await create(id, body).expect(409);
    await update(id, body, 1, 1).expect(403);
    await http
      .put(path + '/expenses/' + id)
      .set(headers[0])
      .set('Idempotency-Key', randomUUID())
      .send(body)
      .expect(428);
    const next = { ...body, title: 'Đã sửa' };
    const edits = await Promise.all([update(id, next, 1), update(id, next, 1, 2)]);
    expect(edits.map((r) => r.status).sort()).toEqual([200, 412]);
    expect(edits.find((r) => r.status === 200)?.headers.etag).toBe('"2"');
    expect((await create(id, body, key).expect(201)).body).toEqual(a[0].body);
    expect(
      (await admin.query('SELECT count(*)::int AS count FROM money.audit_events WHERE target_id=$1', [id])).rows[0]
        .count,
    ).toBe(2);
    await admin.query("UPDATE money.memberships SET status='disabled' WHERE ledger_id=$1 AND person_id=$2", [
      ledger,
      people[0],
    ]);
    try {
      await create(id, body, key).expect(403);
      await http
        .get(path + '/expenses/' + id)
        .set(headers[0])
        .expect(403);
    } finally {
      await admin.query("UPDATE money.memberships SET status='active' WHERE ledger_id=$1 AND person_id=$2", [
        ledger,
        people[0],
      ]);
    }
  });
  it('pages by microsecond and UUID, binds the cursor to filters and applies Vietnam civil dates', async () => {
    const firstId = randomUUID(),
      secondId = randomUUID(),
      thirdId = randomUUID();
    const basic = {
      ...input([people[1]]),
      payerId: people[2],
      category: 'Cà phê',
      split: { mode: 'fixed', fixedPerPersonVnd: '100500' },
    };
    const early = '2026-01-01T17:00:00.000001Z',
      late = '2026-01-01T17:00:00.000002Z';
    for (const [id, time] of [
      [firstId, early],
      [secondId, late],
      [thirdId, late],
      [randomUUID(), '2026-01-01T16:59:59.999999Z'],
      [randomUUID(), '2026-01-02T17:00:00Z'],
    ]) {
      await create(id, { ...basic, occurredAt: time }).expect(201);
    }
    const list = (params: object, actor = 0) =>
      http
        .get(path + '/expenses')
        .set(headers[actor])
        .query(params);
    const filters = { from: '2026-01-02', to: '2026-01-03', category: basic.category, subjectId: people[2], limit: 1 };
    const page1 = (await list(filters).expect(200)).body;
    const page2 = (await list({ ...filters, cursor: page1.nextCursor }).expect(200)).body;
    const page3 = (await list({ ...filters, cursor: page2.nextCursor }).expect(200)).body;
    expect(page3.nextCursor).toBeNull();
    expect([page1, page2, page3].map((page) => page.items[0].id)).toEqual([
      ...[secondId, thirdId].sort().reverse(),
      firstId,
    ]);
    expect(page1.items[0]).toEqual((await http.get(path + '/expenses/' + page1.items[0].id).set(headers[0])).body);
    const participants = await list({ ...filters, subjectId: people[1], limit: 100 }).expect(200);
    expect(participants.body.items).toHaveLength(3);
    expect((await list({ ...filters, subjectId: people[0] })).body.items).toEqual([]);
    for (const change of [
      { from: '2026-02-30' },
      { to: '2026-01-02' },
      { limit: 101 },
      { cursor: 'broken' },
      { category: 'Khác', cursor: page1.nextCursor },
    ])
      await list({ ...filters, ...change }).expect(400);
    await list({ from: filters.from }).expect(400);
    await list(filters, 3).expect(404);
    await list({ ...filters, subjectId: people[3] }).expect(404);
  });
  it('soft deletes once, hides the tombstone and keeps historical rows and the client UUID', async () => {
    const id = randomUUID(),
      key = randomUUID(),
      basic = input(people.slice(0, 3));
    await create(id, basic).expect(201);
    const before = (await admin.query('SELECT revision FROM money.ledgers WHERE id=$1', [ledger])).rows[0].revision;
    const remove = (actor: number, tag: string, receipt: string = key) =>
      http
        .delete(path + '/expenses/' + id)
        .set(headers[actor])
        .set('If-Match', tag)
        .set('Idempotency-Key', receipt);
    await remove(1, '"1"').expect(403);
    await remove(3, '"1"').expect(404);
    await remove(0, '').expect(428);
    await remove(0, '"8"').expect(412);
    await http
      .delete(path + '/expenses/' + id)
      .set('Cookie', headers[0].Cookie)
      .expect(403);
    const results = await Promise.all([remove(2, '"1"'), remove(2, '"1"')]);
    expect(results.map((r) => [r.status, r.text])).toEqual([
      [204, ''],
      [204, ''],
    ]);
    await remove(2, '"2"').expect(409);
    await remove(2, '"1"', randomUUID()).expect(404);
    await http
      .get(path + '/expenses/' + id)
      .set(headers[0])
      .expect(404);
    await update(id, basic, 2).expect(404);
    await create(id, basic).expect(409);
    expect(
      (
        await http
          .get(path + '/expenses')
          .set(headers[0])
          .expect(200)
      ).body.items.map((p) => p.id),
    ).not.toContain(id);
    const record = (
      await admin.query(
        `SELECT deleted_at IS NOT NULL AS deleted,revision::int,
      (SELECT count(*)::int FROM money.allocations WHERE expense_id=$1) AS parts,
      (SELECT count(*)::int FROM money.audit_events WHERE target_id=$1 AND action='expense.delete') AS events FROM money.expenses WHERE id=$1`,
        [id],
      )
    ).rows[0];
    expect(record).toEqual({ deleted: true, revision: 2, parts: 3, events: 1 });
    expect(
      Number((await admin.query('SELECT revision FROM money.ledgers WHERE id=$1', [ledger])).rows[0].revision),
    ).toBe(Number(before) + 1);
    await admin.query("UPDATE money.memberships SET role='member' WHERE ledger_id=$1 AND person_id=$2", [
      ledger,
      people[2],
    ]);
    try {
      await remove(2, '"1"').expect(403);
    } finally {
      await admin.query("UPDATE money.memberships SET role='admin' WHERE ledger_id=$1 AND person_id=$2", [
        ledger,
        people[2],
      ]);
    }
  });
  it('confirms and reverses a share atomically and reconciles both directions without netting', async () => {
    const [creator, debtor, adminId, outsider] = people;
    const date = '2026-04-02T00:00:00+07:00',
      range = { from: '2026-04-02', to: '2026-04-03' };
    const e1 = randomUUID(),
      e2 = randomUUID(),
      e3 = randomUUID();
    const fixed = {
      ...input([creator, debtor]),
      occurredAt: date,
      totalVnd: '8000',
      split: { mode: 'fixed', fixedPerPersonVnd: '4000' },
    };
    await create(e1, fixed).expect(201);
    await create(e2, {
      ...fixed,
      payerId: debtor,
      totalVnd: '6000',
      split: { mode: 'custom', amountsVnd: { [creator]: '6000', [debtor]: '0' } },
    }).expect(201);
    await create(e3, {
      ...fixed,
      participantIds: [debtor, adminId],
      totalVnd: '9000',
      split: { mode: 'custom', amountsVnd: { [debtor]: '9000', [adminId]: '0' } },
    }).expect(201);
    const balances = (actor: number, subjectId?: string) =>
      http
        .get(path + '/balances')
        .set(headers[actor])
        .query({ ...range, subjectId });
    const pay = (id: string, user: string, actor: number, rev: number, body: object, key: string = randomUUID()) =>
      http
        .put(path + '/expenses/' + id + '/allocations/' + user + '/payment')
        .set(headers[actor])
        .set('If-Match', '"' + rev + '"')
        .set('Idempotency-Key', key)
        .send(body);
    const yes = { paid: true },
      no = { paid: false },
      key = randomUUID();
    const original = (await balances(0).expect(200)).body;
    expect(original).toMatchObject({
      subjectId: creator,
      payableVnd: '6000',
      receivableVnd: '13000',
      toPay: [{ counterpartyId: debtor, totalVnd: '6000' }],
      toReceive: [{ counterpartyId: debtor, totalVnd: '13000' }],
    });
    expect(original.toReceive[0].items.map((i) => i.expenseId).sort()).toEqual([e1, e3].sort());
    expect((await balances(2, debtor).expect(200)).body).toMatchObject({ payableVnd: '13000', receivableVnd: '6000' });
    await balances(0, debtor).expect(403);
    await balances(2, outsider).expect(404);
    await balances(3).expect(404);
    const excluded = await http
      .get(path + '/balances')
      .set(headers[0])
      .query({ from: '2026-04-01', to: '2026-04-02' })
      .expect(200);
    expect(excluded.body).toMatchObject({ payableVnd: '0', receivableVnd: '0', toPay: [], toReceive: [] });
    await http
      .get(path + '/balances?to=2026-04-02')
      .set(headers[0])
      .expect(400);
    await pay(e1, debtor, 1, 1, yes).expect(403);
    await pay(e1, debtor, 3, 1, yes).expect(404);
    await pay(e1, creator, 0, 1, yes).expect(422);
    await pay(e3, adminId, 0, 1, yes).expect(422);
    await pay(e1, adminId, 0, 1, yes).expect(404);
    await pay(e1, debtor, 0, 1, { ...yes, amountVnd: '100' }).expect(422);
    await http
      .put(path + '/expenses/' + e1 + '/allocations/' + debtor + '/payment')
      .set('Cookie', headers[0].Cookie)
      .send(yes)
      .expect(403);
    await http
      .put(path + '/expenses/' + e1 + '/allocations/' + debtor + '/payment')
      .set(headers[0])
      .set('Idempotency-Key', key)
      .send(yes)
      .expect(428);
    const concurrent = await Promise.all([pay(e1, debtor, 0, 1, yes, key), pay(e1, debtor, 0, 1, yes, key)]);
    expect(concurrent.map((r) => r.status)).toEqual([200, 200]);
    expect(concurrent[0].body).toEqual(concurrent[1].body);
    expect(concurrent[0].headers.etag).toBe('"2"');
    expect(concurrent[0].body.allocations.find((a) => a.userId === debtor)).toMatchObject({
      paid: true,
      confirmedBy: creator,
      paidAt: expect.any(String),
    });
    await pay(e1, creator, 0, 1, yes, key).expect(409);
    await pay(e1, debtor, 0, 1, no).expect(412);
    expect((await pay(e1, debtor, 0, 2, yes).expect(200)).headers.etag).toBe('"2"');
    expect((await balances(0).expect(200)).body).toMatchObject({ payableVnd: '6000', receivableVnd: '9000' });
    expect((await balances(2, debtor).expect(200)).body).toMatchObject({ payableVnd: '9000', receivableVnd: '6000' });
    const reversed = await pay(e1, debtor, 2, 2, no).expect(200);
    expect(reversed.headers.etag).toBe('"3"');
    expect(reversed.body.allocations.find((a) => a.userId === debtor)).toMatchObject({
      paid: false,
      confirmedBy: null,
      paidAt: null,
    });
    await pay(e1, debtor, 0, 1, yes, key).expect(200);
    const restored = (await balances(0).expect(200)).body;
    expect(restored.receivableVnd).toBe(original.receivableVnd);
    expect(restored.toReceive[0].items.find((i) => i.expenseId === e1).revision).toBe(3);
    const events = (
      await admin.query(
        'SELECT paid,actor_id,amount_vnd::text FROM money.payment_events WHERE ledger_id=$1 AND expense_id=$2 ORDER BY recorded_at',
        [ledger, e1],
      )
    ).rows;
    expect(events).toEqual([
      { paid: true, actor_id: creator, amount_vnd: '4000' },
      { paid: false, actor_id: adminId, amount_vnd: '4000' },
    ]);
    const audit = await admin.query(
      "SELECT count(*)::int AS count FROM money.audit_events WHERE ledger_id=$1 AND target_id=$2 AND action='expense.payment'",
      [ledger, e1],
    );
    expect(audit.rows[0].count).toBe(2);
  });
  it('validates every batch item before committing, snapshots history and reports from the complete ledger', async () => {
    const [creator, debtor, manager] = people;
    const e1 = randomUUID(),
      e2 = randomUUID(),
      key = randomUUID(),
      range = { from: '2026-06-11', to: '2026-06-13' };
    const fixed = {
      ...input([creator, debtor]),
      occurredAt: '2026-06-11T00:00:00+07:00',
      title: 'First',
      totalVnd: '8000',
      split: { mode: 'fixed', fixedPerPersonVnd: '4000' },
    };
    await create(e1, fixed).expect(201);
    await http
      .post(path + '/expenses')
      .set(headers[2])
      .set('Idempotency-Key', randomUUID())
      .send({
        ...fixed,
        id: e2,
        title: 'Second',
        category: 'Khác',
        payerId: manager,
        occurredAt: '2026-06-12T23:59:59+07:00',
        totalVnd: '6000',
        split: { mode: 'custom', amountsVnd: { [creator]: '500', [debtor]: '5500' } },
      })
      .expect(201);
    const route = path + '/payment-batches';
    const items = [
      { expenseId: e1, revision: 1 },
      { expenseId: e2, revision: 1 },
    ];
    const submit = (rows: typeof items, actor = 2, k: string = key) =>
      http.post(route).set(headers[actor]).set('Idempotency-Key', k).send({ debtorId: debtor, items: rows });
    const report = (actor: number, subjectId?: string) =>
      http
        .get(path + '/reports/summary')
        .set(headers[actor])
        .query({ ...range, subjectId });
    const state = async () => {
      const counts = await admin.query(
        `SELECT revision::int,
        (SELECT count(*) FROM money.payment_batches WHERE ledger_id=$1) AS batches,
        (SELECT count(*) FROM money.payment_batch_items WHERE ledger_id=$1) AS items,
        (SELECT count(*) FROM money.payment_events WHERE ledger_id=$1) AS events,
        (SELECT count(*) FROM money.audit_events WHERE ledger_id=$1) AS audits,
        (SELECT count(*) FROM money.idempotency_records WHERE ledger_id=$1) AS receipts
        FROM money.ledgers WHERE id=$1`,
        [ledger],
      );
      const expenses = await Promise.all(
        [e1, e2].map((id) =>
          http
            .get(path + '/expenses/' + id)
            .set(headers[0])
            .expect(200),
        ),
      );
      return { counts: counts.rows[0], expenses: expenses.map((r) => r.body) };
    };
    const before = await state(),
      global = (await report(0).expect(200)).body;
    expect(global).toMatchObject({
      subjectId: null,
      expenseTotalVnd: '14000',
      allocatedVnd: '14000',
      advancedVnd: '14000',
      confirmedVnd: '0',
      payableVnd: null,
      receivableVnd: null,
    });
    expect(global.byDay.map((r) => [r.date, r.expenseTotalVnd])).toEqual([
      ['2026-06-11', '8000'],
      ['2026-06-12', '6000'],
    ]);
    expect(global.byCategory).toHaveLength(2);
    await report(0, debtor).expect(403);
    await report(3).expect(404);
    await http
      .get(path + '/reports/summary')
      .set(headers[0])
      .expect(400);
    await http
      .get(path + '/reports/summary?from=2024-01-01&to=2025-01-02')
      .set(headers[0])
      .expect(400);
    const empty = await http
      .get(path + '/reports/summary?from=2001-01-01&to=2001-01-02')
      .set(headers[0])
      .expect(200);
    expect(empty.body).toMatchObject({ expenseTotalVnd: '0', byDay: [], byCategory: [] });
    await submit([items[0], { ...items[1], revision: 9 }]).expect(409);
    await submit(items, 0).expect(403);
    await submit([items[0], items[0]]).expect(422);
    await submit(items, 3).expect(404);
    expect(await state()).toEqual(before);
    const [one, two] = await Promise.all([submit(items), submit(items)]);
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(one.body).toEqual(two.body);
    const batch = one.body;
    expect(batch).toMatchObject({
      debtorId: debtor,
      actorId: manager,
      totalVnd: '9500',
      succeededVnd: '9500',
      status: 'completed',
    });
    expect(batch.items.map((i) => i.appliedRevision)).toEqual([2, 2]);
    await submit([items[0]]).expect(409);
    const after = await state();
    expect(after.expenses.map((e) => e.revision)).toEqual([2, 2]);
    expect(Number(after.counts.events) - Number(before.counts.events)).toBe(2);
    expect(Number(after.counts.receipts) - Number(before.counts.receipts)).toBe(1);
    const subject = (await report(2, debtor).expect(200)).body;
    expect(subject).toMatchObject({
      expenseTotalVnd: '14000',
      allocatedVnd: '9500',
      advancedVnd: '0',
      confirmedVnd: '9500',
      payableVnd: '0',
      receivableVnd: '0',
    });
    expect(subject.byDay.map((r) => r.confirmedVnd)).toEqual(['4000', '5500']);
    expect(subject.byCategory.map((r) => r.confirmedVnd).sort()).toEqual(['4000', '5500']);
    expect((await report(2, manager)).body).toMatchObject({
      expenseTotalVnd: '6000',
      allocatedVnd: '0',
      advancedVnd: '6000',
      confirmedVnd: '5500',
      receivableVnd: '500',
    });
    for (const id of [e1, e2]) {
      await http
        .put(path + '/expenses/' + id + '/allocations/' + debtor + '/payment')
        .set(headers[2])
        .set('If-Match', '"2"')
        .set('Idempotency-Key', randomUUID())
        .send({ paid: false })
        .expect(200);
    }
    expect((await report(0)).body).toEqual(global);
    await update(e1, { ...fixed, title: 'Changed' }, 3).expect(200);
    expect(
      (
        await http
          .get(route + '/' + batch.id)
          .set(headers[0])
          .expect(200)
      ).body,
    ).toEqual(batch);
    const legacy = randomUUID();
    await admin.query(
      "INSERT INTO money.payment_batches(id,ledger_id,debtor_id,actor_id,status,total_vnd,succeeded_vnd) VALUES($1,$2,$3,$4,'legacy_partial',4000,0)",
      [legacy, ledger, debtor, manager],
    );
    await admin.query(
      "INSERT INTO money.payment_batch_items(ledger_id,batch_id,expense_id,amount_vnd,title,occurred_at,status) VALUES($1,$2,$3,4000,'legacy',now(),'failed')",
      [ledger, legacy, e1],
    );
    const page = (await http.get(route).set(headers[1]).query({ limit: 1, subjectId: debtor }).expect(200)).body;
    expect(page.items[0]).toMatchObject({
      id: legacy,
      status: 'legacy_partial',
      succeededVnd: '0',
      items: [{ status: 'failed', appliedRevision: null }],
    });
    expect(
      (await http.get(route).set(headers[1]).query({ limit: 1, subjectId: debtor, cursor: page.nextCursor })).body,
    ).toEqual({ items: [batch], nextCursor: null });
    await http.get(route).set(headers[1]).query({ cursor: page.nextCursor }).expect(400);
  });
  it('retains confirmed allocations and historical members while editing', async () => {
    const ids = people.slice(0, 3);
    const id = randomUUID();
    const body = { ...input(ids), totalVnd: '3000', split: { mode: 'fixed', fixedPerPersonVnd: '1000' } };
    await create(id, body).expect(201);
    await admin.query(
      'UPDATE money.allocations SET paid_at=now(), confirmed_by=$3 WHERE expense_id=$1 AND person_id=$2',
      [id, ids[1], ids[0]],
    );
    await admin.query("UPDATE money.memberships SET status='disabled' WHERE ledger_id=$1 AND person_id=$2", [
      ledger,
      ids[1],
    ]);
    try {
      await http
        .delete(path + '/expenses/' + id)
        .set(headers[0])
        .set('If-Match', '"1"')
        .set('Idempotency-Key', randomUUID())
        .expect(409);
      await preview(body).expect(422);
      await http
        .post(path + '/expenses/split-preview')
        .query({ expenseId: id })
        .set(headers[0])
        .send(body)
        .expect(200);
      const before = await http
        .get(path + '/expenses/' + id)
        .set(headers[0])
        .expect(200);
      await update(id, { ...body, payerId: ids[2] }, 1).expect(409);
      await update(id, { ...body, totalVnd: '6000', split: { mode: 'fixed', fixedPerPersonVnd: '2000' } }, 1).expect(
        409,
      );
      const result = await update(
        id,
        { ...body, title: 'Sau xác nhận', participantIds: [ids[2], ids[0], ids[1]] },
        1,
      ).expect(200);
      expect(result.body.allocations[2]).toEqual(before.body.allocations[1]);
      expect(result.body.allocations[2].paid).toBe(true);
    } finally {
      await admin.query("UPDATE money.memberships SET status='active' WHERE ledger_id=$1 AND person_id=$2", [
        ledger,
        ids[1],
      ]);
    }
  });
  const itWithCollector = it.skipIf(!existsSync(collectorPath) || !existsSync(fixturePath));
  itWithCollector('imports meals atomically and preserves edits and soft deletion on retries', async () => {
    const { classifyMeal, collectMeals } = await import(pathToFileURL(collectorPath).href);
    const mealFixture = JSON.parse(await readFile(fixturePath, 'utf8'));
    const credential = randomBytes(32).toString('base64url');
    await admin.query('INSERT INTO money.import_credentials(token_hash,ledger_id) VALUES($1,$2)', [
      createHash('sha256').update(credential).digest(),
      ledger,
    ]);
    const endpoint = '/api/rpa-money/internal/v1/ledgers/' + ledger + '/imports/vpbank-meals';
    const { message, config } = mealFixture;
    const body = classifyMeal(message, config).body;
    expect(body.externalKey).toBe(createHash('sha256').update('VPBank|000001|F-001').digest('hex'));
    const send = (data = body) =>
      http
        .post(endpoint)
        .set('Authorization', 'Bearer ' + credential)
        .set('Idempotency-Key', data.externalKey)
        .send(data);
    await http.post(endpoint).set(headers[2]).send(body).expect(401);
    await http
      .post(endpoint.replace(ledger, randomUUID()))
      .set('Authorization', 'Bearer ' + credential)
      .send(body)
      .expect(403);
    await send().set('Idempotency-Key', 'different').expect(400);
    await send().expect(422);
    await admin.query('UPDATE money.ledgers SET meal_import_owner_id=$1 WHERE id=$2', [people[0], ledger]);
    await send().expect(422);
    await admin.query('UPDATE money.ledgers SET meal_import_owner_id=$1 WHERE id=$2', [people[2], ledger]);
    for (const at of [
      '2025-12-02T11:29:59+07:00',
      '2025-12-02T14:00:00.000001+07:00',
      '2025-12-02T14:00:01+07:00',
      '2099-02-01T13:00:00+07:00',
    ])
      await send({ ...body, occurredAt: at }).expect(422);
    await http
      .post(endpoint)
      .set('Authorization', 'Bearer ' + credential)
      .set('Idempotency-Key', body.externalKey)
      .send({ ...body, payerId: people[1] })
      .expect(422);
    const concurrent = await Promise.all([send(), send()]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([200, 201]);
    const created = concurrent.find((r) => r.status === 201).body;
    const replay = { ...created, replayed: true };
    expect(concurrent.find((r) => r.status === 200).body).toEqual(replay);
    const expensePath = path + '/expenses/' + created.expenseId;
    const read = () => http.get(expensePath).set(headers[2]);
    const original = (await read().expect(200)).body;
    expect(original).toMatchObject({
      title: 'Ăn trưa · Quán mẫu',
      detail: '',
      source: 'vpbank_meal',
      creatorId: people[2],
      payerId: people[2],
      participantIds: [people[2]],
      allocations: [{ userId: people[2], amountVnd: '125000', paid: false }],
      revision: 1,
    });
    const edit = {
      ...input([people[2], people[1]]),
      title: 'Edited meal',
      totalVnd: '125000',
      split: { mode: 'custom', amountsVnd: { [people[2]]: '25000', [people[1]]: '100000' } },
    };
    const changed = (await update(created.expenseId, edit, 1, 2).expect(200)).body;
    const tx = message.transaction;
    const batch = [
      message,
      { ...message, providerAuthenticated: false },
      ...['card', 'qrpay', 'credit'].map((kind) => ({ ...message, transaction: { ...tx, kind } })),
      { ...message, transaction: { ...tx, code: '' } },
    ];
    let attempts = 0;
    const collect = () =>
      collectMeals(
        batch,
        config,
        async (data: typeof body) => {
          if (++attempts === 1) return 503;
          return (await send(data)).status;
        },
        async () => undefined,
      );
    expect(await collect()).toEqual({ posted: 0, replayed: 1, skipped: 3, review: 2 });
    expect((await send({ ...body, occurredAt: '2025-12-02T04:30:00Z' }).expect(200)).body).toEqual(replay);
    expect((await read().expect(200)).body).toEqual(changed);
    await http
      .delete(expensePath)
      .set(headers[2])
      .set('If-Match', '"2"')
      .set('Idempotency-Key', randomUUID())
      .expect(204);
    expect((await send().expect(200)).body).toEqual(replay);
    expect((await collect()).replayed).toBe(1);
    await read().expect(404);
    for (let i = 0; i < 2; i++)
      expect((await send({ ...body, amountVnd: '125001' }).expect(409)).body.code).toBe('IMPORT_KEY_CONFLICT');
    const second = await send({
      ...body,
      externalKey: randomBytes(32).toString('hex'),
      occurredAt: '2025-12-02T14:00:00+07:00',
      recipient: '123456789',
    }).expect(201);
    expect(second.body.expenseId).not.toBe(created.expenseId);
    expect((await http.get(path + '/expenses/' + second.body.expenseId).set(headers[2])).body.title).toBe('Ăn trưa');
    const list = () => http.get(path + '/imports').set(headers[2]);
    await http
      .get(path + '/imports')
      .set(headers[1])
      .expect(403);
    const first = (await list().query({ status: 'posted', limit: 1 }).expect(200)).body;
    const last = (await list().query({ status: 'posted', limit: 1, cursor: first.nextCursor }).expect(200)).body;
    expect(last.items[0].importId).toBe(created.importId);
    expect(last.nextCursor).toBeNull();
    await list().query({ status: 'review', cursor: first.nextCursor }).expect(400);
    const warnings = (await list().query({ status: 'review' }).expect(200)).body.items;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ expenseId: null, failureCode: 'IMPORT_KEY_CONFLICT' });
    expect(Object.keys(warnings[0]).sort()).toEqual([
      'expenseId',
      'failureCode',
      'importId',
      'occurredAt',
      'receivedAt',
      'source',
      'status',
    ]);
    expect(
      (
        await admin.query('SELECT revision::int,deleted_at IS NOT NULL AS deleted FROM money.expenses WHERE id=$1', [
          created.expenseId,
        ])
      ).rows[0],
    ).toEqual({ revision: 3, deleted: true });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM money.audit_events WHERE target_id=$1 AND action='import.posted'",
          [created.expenseId],
        )
      ).rows[0].n,
    ).toBe(1);
    await admin.query('DELETE FROM money.import_credentials WHERE ledger_id=$1', [ledger]);
    await send().expect(401);
  });
  it('enforces self-service bank profiles, versioned QR quotes, scoped audit and idempotency', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'rpa-bank-test-'));
    const prior = process.env.RPA_MONEY_BANK_KEY_FILE;
    process.env.RPA_MONEY_BANK_KEY_FILE = join(folder, 'keys.json');
    const keyFile = process.env.RPA_MONEY_BANK_KEY_FILE;
    const keys = { v1: randomBytes(32).toString('base64'), v2: randomBytes(32).toString('base64') },
      fingerprintKey = randomBytes(32).toString('base64');
    const configure = (active: string) =>
      writeFile(keyFile, JSON.stringify({ active, keys, fingerprintKey }), { mode: 0o600 });
    try {
      await configure('v1');
      const [creditor, debtor] = people;
      const bank = path + '/bank-profile',
        qr = path + '/qr-quote';
      const profile = { bankBin: '970415', accountNumber: '0011001932418' };
      const put = (condition: string, value: string, key: string = randomUUID()) =>
        http.put(bank).set(headers[0]).set(condition, value).set('Idempotency-Key', key).send(profile);
      const input = { creditorId: creditor, fromDate: '2024-01-05', toDate: '2024-01-06', expectedTotalVnd: '120000' };
      const quote = (body: object, actor = 1) => http.post(qr).set(headers[actor]).send(body);
      const expenseId = randomUUID();
      await create(expenseId, {
        payerId: creditor,
        participantIds: [debtor],
        title: 'QR fixture',
        detail: '',
        occurredAt: '2024-01-05T12:00:00+07:00',
        totalVnd: '120000',
        category: 'Khác',
        split: { mode: 'custom', amountsVnd: { [debtor]: '120000' } },
      }).expect(201);
      expect((await quote(input).expect(404)).body.code).toBe('BANK_PROFILE_MISSING');
      const key = randomUUID(),
        first = await put('If-None-Match', '*', key).expect(201);
      expect((await put('If-None-Match', '*', key).expect(201)).body).toEqual(first.body);
      expect(first.body.maskedAccountNumber).toBe('••••2418');
      expect(JSON.stringify(first.body)).not.toContain(profile.accountNumber);
      const ciphertext = (
        await admin.query('SELECT encrypted_account FROM money.bank_profiles WHERE ledger_id=$1 AND owner_id=$2', [
          ledger,
          creditor,
        ])
      ).rows[0].encrypted_account;
      expect(ciphertext.includes(Buffer.from(profile.accountNumber))).toBe(false);
      await http.get(bank).set(headers[2]).expect(404);
      await quote({ ...input, subjectId: debtor }, 2).expect(422);
      await quote(input, 2).expect(409);
      await quote({ ...input, expectedTotalVnd: '1' }).expect(409);
      const good = await quote({ ...input, expectedProfileRevision: first.body.revision }).expect(200);
      expect(good.body.vietQrPayload).toBe(
        '00020101021238570010A00000072701270006970415011300110019324180208QRIBFTTA530370454061200005802VN6304B34B',
      );
      expect(good.body.nameVerified).toBe(false);
      expect((await http.get(path + '/expenses/' + expenseId).set(headers[1])).body.revision).toBe(1);
      await configure('v2');
      expect((await http.get(bank).set(headers[0]).expect(200)).body).toEqual(first.body);
      const second = await put('If-Match', first.headers.etag).expect(200);
      await put('If-Match', first.headers.etag).expect(412);
      const delKey = randomUUID();
      const del = () =>
        http.delete(bank).set(headers[0]).set('Idempotency-Key', delKey).set('If-Match', second.headers.etag);
      await del().expect(204);
      await del().expect(204);
      const third = await put('If-None-Match', '*').expect(201);
      expect(third.body.revision).toBeGreaterThan(second.body.revision);
      await quote({ ...input, expectedProfileRevision: first.body.revision }).expect(409);
      const audit = path + '/audit-events';
      await http.get(audit).set(headers[1]).expect(403);
      const page = (await http.get(audit).query({ limit: 1 }).set(headers[2]).expect(200)).body;
      expect(page.items[0].action).toBe('bankProfile.put');
      expect(JSON.stringify(page)).not.toContain(profile.accountNumber);
      expect(
        (await http.get(audit).query({ limit: 1, cursor: page.nextCursor }).set(headers[2]).expect(200)).body.items[0]
          .action,
      ).toBe('bankProfile.delete');
    } finally {
      if (prior) process.env.RPA_MONEY_BANK_KEY_FILE = prior;
      else delete process.env.RPA_MONEY_BANK_KEY_FILE;
      await rm(folder, { recursive: true });
    }
  });
  it('creates temporary members once and approves, disables and reactivates a linked member', async () => {
    const tmp = path + '/members/temporary',
      key = randomUUID();
    const make = (actor: number) =>
      http.post(tmp).set(headers[actor]).set('Idempotency-Key', key).send({ displayName: 'Test member' });
    await make(0).expect(403);
    const created = (await make(2).expect(201)).body;
    expect((await make(2).expect(201)).body).toEqual(created);
    const member = (id: string, revision: number, status: string, actor = 2) =>
      http
        .patch(path + '/members/' + id)
        .set(headers[actor])
        .set('If-Match', '"' + revision + '"')
        .set('Idempotency-Key', randomUUID())
        .send({ status });
    await member(created.userId, 1, 'disabled').expect(422);
    await member(people[2], 1, 'disabled').expect(422);
    await admin.query(
      "INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES($1,$2,'member','pending')",
      [ledger, people[3]],
    );
    await member(people[3], 1, 'active', 0).expect(403);
    expect((await member(people[3], 1, 'active').expect(200)).body.revision).toBe(2);
    await member(people[3], 1, 'disabled').expect(412);
    await member(people[3], 2, 'disabled').expect(200);
    await http
      .get(path + '/members')
      .set(headers[3])
      .expect(401);
    await member(people[3], 3, 'active').expect(200);
    await http
      .get(path + '/members')
      .set(headers[3])
      .expect(401);
  });
});
