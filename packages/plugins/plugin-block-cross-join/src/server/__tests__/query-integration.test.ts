// SPDX-License-Identifier: Apache-2.0

import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import Plugin from '../plugin';

let app: MockServer;
let reader: ReturnType<MockServer['agent']>;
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
      [Plugin, { name: 'plugin-block-cross-join' }],
    ],
  });
  const collection = app.db.collection({
    name: 'joinDocuments',
    fields: [
      { name: 'ownerId', type: 'integer' },
      { name: 'title', type: 'string' },
      { name: 'secret', type: 'string' },
    ],
  });
  await collection.sync();
  await app.db.getRepository('roles').create({ values: { name: 'join-reader', title: 'Reader' } });
  const user = await app.db
    .getRepository('users')
    .create({ values: { username: 'join-reader', roles: ['join-reader'] } });
  await collection.repository.create({ values: { ownerId: user.id, title: 'mine', secret: 'hidden' } });
  await collection.repository.create({ values: { ownerId: 999, title: 'other', secret: 'hidden' } });
  reader = await app.agent().login(user, 'join-reader');
  app.acl.define({
    role: 'join-reader',
    actions: {
      'joinBatchRows:list': { fields: ['id', 'ref'] },
      'joinDocuments:list': { fields: ['id', 'title'], filter: { ownerId: user.id } },
    },
  });
}, 120000);
afterAll(async () => {
  await app?.destroy();
});

it('returns only authorized rows and fields through the real HTTP action', async () => {
  const response = await reader
    .resource('crossJoin')
    .query({ values: { config: { primarySource: { dataSource: 'main', collection: 'joinDocuments' } } } });
  expect(response.status).toBe(200);
  expect(response.body.data).toHaveLength(1);
  expect(response.body.data[0]).toMatchObject({ 'primary.id': expect.any(Number), 'primary.title': 'mine' });
  expect(Object.keys(response.body.data[0])).not.toContain('primary.secret');
  expect(response.body.meta.count).toBe(1);
});

it('denies ungranted collections and restricted columns over HTTP', async () => {
  const forbidden = await reader
    .resource('crossJoin')
    .query({ values: { config: { primarySource: { dataSource: 'main', collection: 'users' } } } });
  expect(forbidden.status).toBe(403);
  const secret = await reader.resource('crossJoin').query({
    values: {
      config: {
        primarySource: { dataSource: 'main', collection: 'joinDocuments' },
        columns: [{ source: 0, field: 'secret' }],
      },
    },
  });
  expect(secret.status).toBe(403);
});

it('finds a single match after 10000 rows and preserves both IDs over HTTP', async () => {
  const collection = app.db.collection({ name: 'joinBatchRows', fields: [{ name: 'ref', type: 'integer' }] });
  await collection.sync();
  for (let start = 1; start <= 10001; start += 1000) {
    await collection.model.bulkCreate(
      Array.from({ length: Math.min(1000, 10002 - start) }, (_, i) => ({
        id: start + i,
        ref: start + i === 1 ? 10001 : null,
      })),
    );
  }
  const source = { dataSource: 'main', collection: 'joinBatchRows' };
  const res = await reader.resource('crossJoin').query({
    values: {
      config: {
        primarySource: source,
        joins: [{ ...source, joinType: 'inner', leftField: 'id', rightField: 'ref' }],
        columns: [
          { source: 0, field: 'id' },
          { source: 1, field: 'id' },
        ],
      },
    },
  });
  expect(res.status).toBe(200);
  expect(res.body.meta.count).toBe(1);
  expect(res.body.data).toEqual([{ id: 10001, 'join0.id': 1 }]);
}, 60000);
