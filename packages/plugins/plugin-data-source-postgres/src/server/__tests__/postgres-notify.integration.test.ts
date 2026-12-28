/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Client } from 'pg';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { WorkflowModel } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import { expect, it, vi } from 'vitest';
import { NAMESPACE, POSTGRES_CHANNEL, POSTGRES_TRIGGER } from '../../constants';
import { postgresNotifySql } from '../../notify-sql';
import { PluginDataSourcePostgresServer } from '../plugin';
import { PostgresDataSource } from '../postgres-datasource';

const options = {
  host: process.env.NOCOBASE_POSTGRES_TEST_HOST,
  port: Number(process.env.NOCOBASE_POSTGRES_TEST_PORT),
  database: process.env.NOCOBASE_POSTGRES_TEST_DATABASE,
  username: process.env.NOCOBASE_POSTGRES_TEST_USERNAME,
  password: process.env.NOCOBASE_POSTGRES_TEST_PASSWORD,
  schema: `notify_test_${process.pid}_${Date.now()}`,
  name: 'external',
};
const enabled =
  process.env.NOCOBASE_POSTGRES_DISPOSABLE_TEST === '1' &&
  options.host &&
  options.database &&
  options.port &&
  options.username;

const wait = { interval: 50, timeout: 5000 };

async function listenerCount(writer: Client) {
  const result = await writer.query(`SELECT pid FROM pg_stat_activity WHERE datname = current_database()
    AND application_name = 'nocobase-postgres-notify' AND state = 'idle' AND query = 'LISTEN ${POSTGRES_CHANNEL}'`);
  return result.rowCount;
}

it.skipIf(!enabled)(
  'delivers committed PostgreSQL changes to enabled table and view workflows',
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
      CREATE TABLE customers(id integer PRIMARY KEY, name text);
      INSERT INTO customers VALUES (10, 'ACME');
      CREATE TABLE orders(id integer PRIMARY KEY, status text, customer_id integer DEFAULT 10, note text);
      CREATE VIEW order_view AS SELECT id, status FROM orders WHERE status <> 'hidden';
      ${postgresNotifySql(schema, 'orders', 'id')}
    `);
      const plugin = app.pm.get<WorkflowPlugin>('workflow');
      const trigger = plugin.triggers.get(POSTGRES_TRIGGER);
      expect(trigger).toBeDefined();
      const create = (config: Record<string, unknown>): Promise<WorkflowModel> =>
        app.db.getModel<WorkflowModel>('workflows').create({ type: POSTGRES_TRIGGER, enabled: true, config });
      const tableConfig = { collection: 'external:orders', mode: 1 };
      const viewConfig = { collection: 'external:order_view', sourceTable: 'orders', mode: 2 };
      const source = new PostgresDataSource(options);
      await app.dataSourceManager.add(source);
      expect(await listenerCount(writer)).toBe(0);
      const agent = await app.agent().login(await app.db.getRepository('users').findOne());
      for (const collection of ['posts', 'main:users', 'another:posts', 'external:missing', 'external:order_view']) {
        const response = await agent.resource('workflows').create({
          values: { type: POSTGRES_TRIGGER, config: { collection, mode: 3 } },
        });
        expect(response.status, response.text).toBe(400);
      }
      expect(trigger.validateConfig({ ...tableConfig, mode: 4 })).toBeNull();
      expect(trigger.validateConfig({ ...tableConfig, mode: 5 })).toHaveProperty('mode');
      expect(trigger.validateConfig({ ...tableConfig, sourceTable: 'different' })).toHaveProperty('sourceTable');
      expect(trigger.validateConfig(tableConfig)).toBeNull();
      expect(trigger.validateConfig(viewConfig)).toBeNull();
      const invalid = await app.db.getModel<WorkflowModel>('workflows').create({
        type: POSTGRES_TRIGGER,
        enabled: false,
        config: { collection: 'main:users', mode: 1 },
      });
      const activation = await agent
        .resource('workflows')
        .update({ filterByTk: invalid.id, values: { enabled: true } });
      expect(activation.status, activation.text).toBe(400);
      const table = await create(tableConfig);
      const view = await create(viewConfig);
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(1), wait);
      await writer.query("BEGIN; INSERT INTO orders VALUES(1, 'rollback'); ROLLBACK");
      await writer.query("BEGIN; INSERT INTO orders VALUES(1, 'created')");
      expect(await table.countExecutions()).toBe(0);
      await writer.query('COMMIT');
      await vi.waitFor(async () => expect(await table.countExecutions()).toBe(1), wait);
      const [first] = await table.getExecutions();
      expect(first.context).toMatchObject({
        data: { id: 1, status: 'created' },
        operation: 'INSERT',
        table: 'orders',
        schema,
      });
      expect(first.get('eventKey')).toMatch(new RegExp('^postgres:' + table.id + ':'));
      expect(await view.countExecutions()).toBe(0);
      await table.update({ enabled: false });
      const replacement = new PostgresDataSource(options);
      await app.dataSourceManager.add(replacement);
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(1), wait);
      const change = { id: '1', operation: 'UPDATE', schema, table: 'orders' };
      for (const payload of [
        'invalid',
        JSON.stringify({ ...change, schema: 'wrong' }),
        JSON.stringify({ ...change, table: 'other' }),
      ]) {
        await writer.query('SELECT pg_notify($1, $2)', [POSTGRES_CHANNEL, payload]);
      }
      await writer.query("UPDATE orders SET status='paid' WHERE id=1");
      await vi.waitFor(async () => expect(await view.countExecutions()).toBe(1), wait);
      const [second] = await view.getExecutions();
      expect(second.context).toMatchObject({
        data: { id: 1, status: 'paid' },
        operation: 'UPDATE',
        table: 'orders',
        schema,
      });
      await writer.query("INSERT INTO orders VALUES(2, 'created'); UPDATE orders SET status='hidden' WHERE id=1");
      await writer.query("UPDATE orders SET status='settled' WHERE id=2");
      await vi.waitFor(async () => expect(await view.countExecutions()).toBe(2), wait);
      expect(await table.countExecutions()).toBe(1);
      const duplicate = JSON.stringify({
        ...change,
        id: '2',
        eventId: second.get('eventKey').toString().split(':').pop(),
      });
      await writer.query('SELECT pg_notify($1, $2)', [POSTGRES_CHANNEL, duplicate]);
      await writer.query("UPDATE orders SET status='last' WHERE id=2");
      await vi.waitFor(async () => expect(await view.countExecutions()).toBe(3), wait);
      const executions = await view.getExecutions();
      expect(executions.some((execution) => execution.context.data.status === 'last')).toBe(true);
      await view.update({ enabled: false });
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(0), wait);

      // Like a native collection workflow, filter updates by actual changed fields, check the current
      // row against a condition, and provide preloaded associations to downstream nodes.
      const orders = replacement.collectionManager.getCollection('orders');
      orders.setField('customer', { type: 'belongsTo', target: 'customers', foreignKey: 'customer_id' });
      const filtered = await create({
        collection: 'external:orders',
        mode: 3,
        changed: ['status'],
        condition: { status: { $eq: 'paid' } },
        appends: ['customer'],
      });
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(1), wait);
      await writer.query("INSERT INTO orders VALUES(3,'paid'),(4,'pending')");
      await vi.waitFor(async () => expect(await filtered.countExecutions()).toBe(1), wait);
      const [insert] = await filtered.getExecutions();
      expect(insert.context).toMatchObject({ operation: 'INSERT', data: { id: 3, customer: { name: 'ACME' } } });
      await writer.query("UPDATE orders SET note='changed', status='paid' WHERE id=3");
      await writer.query("UPDATE orders SET status='paid' WHERE id=4");
      await vi.waitFor(async () => expect(await filtered.countExecutions()).toBe(2), wait);
      const matches = await filtered.getExecutions();
      expect(matches.find((item) => item.context.operation === 'UPDATE')?.context.data.id).toBe(4);
      await filtered.update({ enabled: false });
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(0), wait);

      // Run a disabled workflow manually with a scalar key or a record selected in the designer.
      const run = (data: unknown) =>
        agent.resource('workflows').execute({
          filterByTk: filtered.id,
          values: { data, operation: 'UPDATE' },
        });
      const skipped = await run(2);
      expect(skipped.body.data.execution).toBeNull();
      const manual = await run({ id: 3, status: 'fake' });
      expect(manual.status, manual.text).toBe(200);
      const [execution] = await filtered.getExecutions({ where: { id: manual.body.data.execution.id } });
      expect(execution.context).toMatchObject({
        operation: 'UPDATE',
        data: { id: 3, status: 'paid', customer: { name: 'ACME' } },
      });
      expect((await run(4)).body.data.execution.id).toBeDefined();
      expect((await run({ id: { $ne: 3 } })).status).toBe(400);
      expect(await filtered.countExecutions()).toBe(4);
    } finally {
      await app.destroy();
      await writer.query('ROLLBACK');
      await writer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await writer.end();
    }
  },
  60000,
);

it.skipIf(!enabled)(
  'delivers committed DELETE snapshots to table and filtered view workflows even after a key is reused',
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
        CREATE TABLE orders(order_id integer PRIMARY KEY, status text, note text,
          secret text DEFAULT 'sensitive', amount bigint DEFAULT 9223372036854775807);
        CREATE VIEW order_view AS SELECT order_id AS id, upper(status) AS label FROM orders WHERE status <> 'hidden';
        INSERT INTO orders VALUES (1, 'paid', repeat('private', 2000)), (2, 'hidden', NULL), (3, 'protected', NULL);
        CREATE FUNCTION cancel_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER zz_cancel BEFORE DELETE ON orders FOR EACH ROW
          WHEN (OLD.order_id = 3) EXECUTE FUNCTION cancel_delete();
      `);
      const source = new PostgresDataSource(options);
      await app.dataSourceManager.add(source);
      source.collectionManager.getCollection('orders').getField('secret').options.hidden = true;
      const root = await app.agent().login(await app.db.getRepository('users').findOne());
      const table = { collection: 'external:orders', mode: 4 };
      const view = { collection: 'external:order_view', sourceTable: 'orders', sourceKey: 'order_id', mode: 4 };
      const setup = async (values: Record<string, unknown>) => {
        const result = await root.resource('dataSources').setupPostgresNotifications({ values });
        expect(result.status, result.text).toBe(200);
        return result.body.data.created;
      };
      expect(await setup({ collection: table.collection })).toBe(true);
      for (const target of [table, view]) {
        expect(await setup(target)).toBe(true);
        expect(await setup(target)).toBe(false);
      }
      expect(await setup({ collection: table.collection })).toBe(false);

      const create = (config: Record<string, unknown>): Promise<WorkflowModel> =>
        app.db.getModel<WorkflowModel>('workflows').create({ type: POSTGRES_TRIGGER, enabled: true, config });
      const deleted = await create(table);
      const second = await create(table);
      const visible = await create(view);
      await vi.waitFor(async () => expect(await listenerCount(writer)).toBe(1), wait);
      await writer.query('BEGIN; DELETE FROM orders; ROLLBACK');
      await writer.query('SELECT pg_notify($1, $2)', [
        POSTGRES_CHANNEL,
        JSON.stringify({
          schema,
          table: 'orders',
          target: 'orders',
          operation: 'DELETE',
          eventId: 'c8ae4336-9782-4ff7-b24c-f419cdc840a5',
          id: 3,
          data: { order_id: 3, status: 'forged' },
        }),
      ]);
      const notifications: string[] = [];
      writer.on('notification', ({ payload }) => notifications.push(payload ?? ''));
      await writer.query(`LISTEN ${POSTGRES_CHANNEL}`);
      await writer.query("BEGIN; DELETE FROM orders; INSERT INTO orders VALUES (1, 'replacement')");
      expect(await deleted.countExecutions()).toBe(0);
      expect(await visible.countExecutions()).toBe(0);
      await writer.query('COMMIT');
      await vi.waitFor(async () => {
        expect(await deleted.countExecutions()).toBe(2);
        expect(await second.countExecutions()).toBe(2);
        expect(await visible.countExecutions()).toBe(1);
      }, wait);
      const events = notifications.map((item) => JSON.parse(item));
      expect(events.filter((event) => event.operation === 'DELETE')).toHaveLength(3);
      expect(events.filter((event) => event.operation === 'INSERT')).toHaveLength(1);
      expect(notifications.join('')).not.toMatch(/private|paid|hidden|protected/i);
      const snapshots = await writer.query("SELECT body FROM nocobase_delete_events WHERE target_name = 'orders'");
      expect(snapshots.rows).toHaveLength(2);
      for (const { body } of snapshots.rows) expect(body).not.toHaveProperty('secret');
      const executions = await deleted.getExecutions();
      for (const item of executions) {
        expect(item.context.data).not.toHaveProperty('secret');
        expect(item.context.data.amount).toBe('9223372036854775807');
      }
      expect(executions.map((item) => item.context.data)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ order_id: 1, status: 'paid', note: 'private'.repeat(2000) }),
          expect.objectContaining({ order_id: 2, status: 'hidden' }),
        ]),
      );
      const [projection] = await visible.getExecutions();
      expect(projection.context).toMatchObject({ operation: 'DELETE', table: 'orders', schema });
      expect(projection.context.data).toEqual({ id: 1, label: 'PAID' });

      await deleted.update({ enabled: false });
      const manual = await root.resource('workflows').execute({
        filterByTk: deleted.id,
        values: { data: { order_id: 1, status: 'forged' } },
      });
      expect(manual.status, manual.text).toBe(200);
      const [simulation] = await deleted.getExecutions({ where: { id: manual.body.data.execution.id } });
      expect(simulation.context).toMatchObject({ operation: 'DELETE', data: { order_id: 1, status: 'replacement' } });
      const remaining = await writer.query('SELECT order_id FROM orders ORDER BY order_id');
      expect(remaining.rows).toEqual([{ order_id: 1 }, { order_id: 3 }]);
    } finally {
      await app.destroy();
      await writer.query('ROLLBACK');
      await writer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await writer.end();
    }
  },
  60_000,
);
