/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { getApp } from '@nocobase/plugin-workflow-test';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { NAMESPACE } from '../../constants';
import { PluginDataSourcePostgresServer } from '../plugin';
import { PostgresDataSource } from '../postgres-datasource';
import { setupPostgresNotifications } from '../workflow/setup';

it('requires an explicit POST by the root role before reading connection metadata', async () => {
  for (const [currentRoles, method, status] of [
    [undefined, 'POST', 403],
    [['member'], 'POST', 403],
    [['root'], 'GET', 405],
  ]) {
    const ctx = { state: { currentRoles }, method } as unknown as Context;
    await expect(setupPostgresNotifications(ctx, async () => {})).rejects.toMatchObject({ status });
  }
});

const options = {
  name: 'external',
  host: process.env.NOCOBASE_POSTGRES_TEST_HOST,
  port: Number(process.env.NOCOBASE_POSTGRES_TEST_PORT),
  database: process.env.NOCOBASE_POSTGRES_TEST_DATABASE,
  username: process.env.NOCOBASE_POSTGRES_TEST_USERNAME,
  password: process.env.NOCOBASE_POSTGRES_TEST_PASSWORD,
  schema: `setup_test_${process.pid}_${Date.now()}`,
};
const enabled =
  process.env.NOCOBASE_POSTGRES_DISPOSABLE_TEST === '1' &&
  options.host &&
  options.port &&
  options.database &&
  options.username;

it.skipIf(!enabled)(
  'sets up table and view notifications idempotently without replacing unrelated PostgreSQL objects',
  async () => {
    const app = await getApp({
      plugins: ['error-handler', 'data-source-main', [PluginDataSourcePostgresServer, { name: NAMESPACE }]],
    });
    const { schema } = options;
    const writer = new Client({ ...options, user: options.username });
    try {
      await writer.connect();
      await writer.query(`
        CREATE SCHEMA "${schema}";
        SET search_path TO "${schema}";
        CREATE TABLE orders (id integer PRIMARY KEY, amount integer);
        CREATE TABLE history (order_id integer PRIMARY KEY);
        CREATE VIEW order_view AS SELECT order_id AS id FROM history;
        CREATE FUNCTION nocobase_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
        CREATE FUNCTION unrelated() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      `);
      await app.dataSourceManager.add(new PostgresDataSource(options));
      const root = await app.agent().login(await app.db.getRepository('users').findOne());
      const member = await app.db.getRepository('users').create({
        values: { username: 'pg-setup-user', roles: ['member'] },
      });
      app.acl.getRole('member').grantAction('dataSources:setupPostgresNotifications');
      const nonRoot = await app.agent().login(member, 'member');
      const table = { collection: 'external:orders' };
      const view = { collection: 'external:order_view', sourceTable: 'history', sourceKey: 'order_id' };
      const request = async (values: Record<string, string | number>, status: number) => {
        const result = await root.resource('dataSources').setupPostgresNotifications({ values });
        expect(result.status, result.text).toBe(status);
        return result.body.data;
      };
      const denied = await nonRoot.resource('dataSources').setupPostgresNotifications({ values: table });
      expect(denied.status, denied.text).toBe(403);
      await request({ collection: 'main:users' }, 400);
      await request({ collection: 'another:posts' }, 400);
      await request({ ...table, sourceTable: 'history' }, 400);
      await request({ ...view, sourceTable: 'order_view' }, 400);
      await request({ ...view, sourceTable: 'missing' }, 400);
      await request({ ...view, sourceKey: 'missing' }, 400);
      await request(table, 409);
      await writer.query(`
        DROP FUNCTION nocobase_notify_change();
        CREATE TRIGGER nocobase_notify_change AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION unrelated();
      `);
      await request(table, 409);
      await writer.query('DROP TRIGGER nocobase_notify_change ON orders');
      expect(await request(table, 200)).toEqual({ schema, table: 'orders', key: 'id', created: true });
      expect(await request(table, 200)).toMatchObject({ created: false });
      expect(await request(view, 200)).toEqual({ schema, table: 'history', key: 'order_id', created: true });
      await request({ collection: view.collection, sourceTable: 'orders', sourceKey: 'amount' }, 409);
      expect(await request({ collection: view.collection, sourceTable: 'orders' }, 200)).toMatchObject({
        created: false,
      });
      const result = await writer.query(`
        SELECT count(*)::int AS count FROM pg_trigger
        WHERE tgrelid IN ('orders'::regclass, 'history'::regclass) AND tgname = 'nocobase_notify_change'
      `);
      expect(result.rows[0].count).toBe(2);

      const deletion = { ...table, mode: 4 };
      await request({ ...table, mode: 5 }, 400);
      await writer.query('ALTER TABLE orders ENABLE ROW LEVEL SECURITY');
      await request(deletion, 400);
      await writer.query('ALTER TABLE orders DISABLE ROW LEVEL SECURITY');
      await writer.query('CREATE TABLE nocobase_delete_events (note text)');
      await request(deletion, 409);
      const source = app.dataSourceManager.get('external') as PostgresDataSource;
      expect(await source.collectionManager.discoverTables()).toContain('nocobase_delete_events');
      await writer.query(`
        DROP TABLE nocobase_delete_events;
        CREATE TRIGGER nocobase_delete_after AFTER DELETE ON orders FOR EACH ROW EXECUTE FUNCTION unrelated();
      `);
      await request(deletion, 409);
      expect((await writer.query("SELECT to_regclass('nocobase_delete_events') AS store")).rows[0].store).toBeNull();
      await writer.query('DROP TRIGGER nocobase_delete_after ON orders');
      expect(await request(deletion, 200)).toMatchObject({ created: true });
      expect(await source.collectionManager.discoverTables()).not.toContain('nocobase_delete_events');
      expect(await source.prepareTables(['nocobase_delete_events'])).toEqual([]);
      await request({ ...view, mode: 4, sourceTable: 'nocobase_delete_events' }, 400);
      await writer.query('ALTER TABLE orders DISABLE TRIGGER nocobase_delete_after');
      await request(deletion, 409);
    } finally {
      await app.destroy();
      await writer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await writer.end();
    }
  },
  60_000,
);
