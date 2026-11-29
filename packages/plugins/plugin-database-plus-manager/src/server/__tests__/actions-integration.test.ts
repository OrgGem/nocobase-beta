// SPDX-License-Identifier: Apache-2.0

import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import Plugin from '../plugin';

let app: MockServer;
let admin: ReturnType<MockServer['agent']>;
let reader: ReturnType<MockServer['agent']>;
let analyst: ReturnType<MockServer['agent']>;

beforeAll(async () => {
  app = await createMockServer({
    acl: true,
    plugins: [
      'field-sort',
      'system-settings',
      'users',
      'auth',
      'acl',
      'data-source-manager',
      'data-source-main',
      'error-handler',
      [Plugin, { name: 'plugin-database-plus-manager' }],
    ],
  });

  const orders = app.db.collection({
    name: 'dpmTestOrders',
    title: 'Test Orders',
    fields: [
      { name: 'ownerId', type: 'integer' },
      { name: 'status', type: 'string' },
      { name: 'amount', type: 'integer' },
      { name: 'reviewedAt', type: 'string' },
    ],
  });
  const codedItems = app.db.collection({
    name: 'dpmCodedItems',
    autoGenId: false,
    fields: [
      { name: 'code', type: 'string', primaryKey: true },
      { name: 'label', type: 'string' },
    ],
  });
  await orders.sync();
  await codedItems.sync();

  await app.db.getRepository('roles').create({ values: { name: 'dpm-reader', title: 'Reader' } });
  await app.db.getRepository('roles').create({ values: { name: 'dpm-analyst', title: 'Analyst' } });

  const readerUser = await app.db
    .getRepository('users')
    .create({ values: { username: 'dpm-reader-user', roles: ['dpm-reader'] } });
  const analystUser = await app.db
    .getRepository('users')
    .create({ values: { username: 'dpm-analyst-user', roles: ['dpm-analyst'] } });

  await orders.repository.create({
    values: { ownerId: readerUser.id, status: 'paid', amount: 100, reviewedAt: '2026-01-01' },
  });
  await orders.repository.create({
    values: { ownerId: readerUser.id, status: 'paid', amount: 250, reviewedAt: null },
  });
  await orders.repository.create({
    values: { ownerId: 9999, status: 'pending', amount: 500, reviewedAt: '2026-01-02' },
  });

  await codedItems.repository.create({ values: { code: 'A1', label: 'First' } });
  await codedItems.repository.create({ values: { code: 'B2', label: 'Second' } });

  app.acl.define({
    role: 'dpm-reader',
    actions: {
      'dpmTestOrders:list': { fields: ['id', 'status', 'reviewedAt'], filter: { ownerId: readerUser.id } },
    },
  });

  app.acl
    .define({
      role: 'dpm-analyst',
      actions: {
        'dpmTestOrders:list': { fields: ['id', 'status', 'amount'], filter: { ownerId: analystUser.id } },
      },
    })
    .snippets.add('pm.plugin-database-plus-manager');

  admin = await app.agent().login(1);
  reader = await app.agent().login(readerUser, 'dpm-reader');
  analyst = await app.agent().login(analystUser, 'dpm-analyst');
}, 120000);

afterAll(async () => {
  await app?.destroy();
});

it('allows logged-in readers to use cursor pagination without granting SQL/index admin actions', async () => {
  const cursorOk = await reader
    .resource('databasePlusManager')
    .cursor({ paginationMode: 'cursor', collection: 'dpmTestOrders', sort: ['id'], limit: 10 });
  expect(cursorOk.status).toBe(200);
  expect(cursorOk.body.data).toHaveLength(2);

  const sqlDenied = await reader.resource('databasePlusManager').runSql({ sql: 'SELECT * FROM users' });
  expect(sqlDenied.status).toBe(403);

  const indexDenied = await reader
    .resource('databasePlusManager')
    .addIndex({ tableName: 'dpmTestOrders', name: 'idx_denied', fields: ['status'] });
  expect(indexDenied.status).toBe(403);
});

it('executes SQL console queries with trailing semicolons and returns wrapped rows + meta', async () => {
  const tableName = app.db.getCollection('dpmTestOrders').tableName();
  const res = await admin
    .resource('databasePlusManager')
    .runSql({ sql: `SELECT status, amount FROM "${tableName}" ORDER BY amount ASC;`, limit: 2 });
  expect(res.status).toBe(200);
  expect(res.body.data).toHaveLength(2);
  expect(res.body.meta).toMatchObject({ rowCount: 2, limit: 2, truncated: true });
});

it('runs aggregate queries with dimensions and enforces collection/field/row ACL', async () => {
  const adminAgg = await admin.resource('databasePlusManager').aggregate({
    values: {
      collection: 'dpmTestOrders',
      measures: [
        { field: '*', aggregation: 'count', alias: 'total_orders' },
        { field: 'amount', aggregation: 'sum', alias: 'total_amount' },
      ],
      dimensions: [{ field: 'status' }],
      orders: [{ field: 'total_amount', order: 'DESC' }],
    },
  });
  expect(adminAgg.status).toBe(200);
  expect(adminAgg.body.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ status: 'pending' }),
      expect.objectContaining({ status: 'paid' }),
    ]),
  );

  const legacyStringDim = await admin.resource('databasePlusManager').aggregate({
    values: {
      collection: 'dpmTestOrders',
      measures: [{ field: 'id', aggregation: 'count' }],
      dimensions: ['status'],
    },
  });
  expect(legacyStringDim.status).toBe(200);

  const forbiddenCollection = await analyst.resource('databasePlusManager').aggregate({
    values: {
      collection: 'users',
      measures: [{ field: 'id', aggregation: 'count' }],
    },
  });
  expect(forbiddenCollection.status).toBe(403);

  const forbiddenField = await analyst.resource('databasePlusManager').aggregate({
    values: {
      collection: 'dpmTestOrders',
      measures: [{ field: 'ownerId', aggregation: 'count' }],
    },
  });
  expect(forbiddenField.status).toBe(403);
});

it('applies saved pagination settings, supports custom primary keys, and preserves NULL sort rows', async () => {
  const saveRes = await admin.resource('databasePlusManager').saveSettings({
    values: {
      paginationMode: 'offset',
      defaultLimit: 1,
      collectionModes: { dpmCodedItems: 'keyset' },
    },
  });
  expect(saveRes.status).toBe(200);
  expect(saveRes.body.data).toMatchObject({
    paginationMode: 'offset',
    defaultLimit: 1,
    collectionModes: { dpmCodedItems: 'keyset' },
  });

  const autoPage1 = await admin.resource('dpmCodedItems').list({ paginationMode: 'auto', sort: ['code'] });
  expect(autoPage1.status).toBe(200);
  expect(autoPage1.body.data).toEqual([expect.objectContaining({ code: 'A1' })]);
  expect(autoPage1.body.meta).toMatchObject({
    mode: 'keyset',
    hasNext: true,
    seekValues: { code: 'A1' },
  });

  const autoPage2 = await admin.resource('databasePlusManager').cursor({
    values: { collection: 'dpmCodedItems', paginationMode: 'keyset', sort: ['code'], after: { code: 'A1' } },
  });
  expect(autoPage2.status).toBe(200);
  expect(autoPage2.body.data).toEqual([expect.objectContaining({ code: 'B2' })]);

  const nullPage1 = await reader.resource('databasePlusManager').cursor({
    collection: 'dpmTestOrders',
    paginationMode: 'cursor',
    sort: ['reviewedAt'],
    limit: 1,
  });
  expect(nullPage1.status).toBe(200);
  expect(nullPage1.body.data).toHaveLength(1);
  expect(nullPage1.body.meta.nextCursor).toBeTruthy();

  const nullPage2 = await reader.resource('databasePlusManager').cursor({
    collection: 'dpmTestOrders',
    paginationMode: 'cursor',
    sort: ['reviewedAt'],
    limit: 1,
    cursor: nullPage1.body.meta.nextCursor,
  });
  expect(nullPage2.status).toBe(200);
  expect(nullPage2.body.data).toHaveLength(1);
  expect(nullPage2.body.data[0].id).not.toBe(nullPage1.body.data[0].id);
});

it('returns collection schema metadata in statistics and manages indexes safely', async () => {
  const overview = await admin.resource('databasePlusManager').statistics({ includeSystem: true });
  expect(overview.status).toBe(200);
  const found = overview.body.data.collections.find((item: { name: string }) => item.name === 'dpmTestOrders');
  expect(found).toBeDefined();
  expect(found.fields.length).toBeGreaterThan(0);
  expect(found.columns.length).toBeGreaterThan(0);
  expect(overview.body.data.dataSources[0]).toMatchObject({ key: 'main' });

  const addIdx = await admin.resource('databasePlusManager').addIndex({
    collection: 'dpmTestOrders',
    name: 'idx_dpm_orders_status',
    fields: [{ attribute: 'status', order: 'DESC' }],
  });
  expect(addIdx.status).toBe(200);

  const listed = await admin.resource('databasePlusManager').listIndexes({
    collection: 'dpmTestOrders',
  });
  expect(listed.status).toBe(200);
  expect(listed.body.data.indexes).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'idx_dpm_orders_status' })]),
  );

  const dropIdx = await admin.resource('databasePlusManager').removeIndex({
    collection: 'dpmTestOrders',
    indexName: 'idx_dpm_orders_status',
  });
  expect(dropIdx.status).toBe(200);
});
