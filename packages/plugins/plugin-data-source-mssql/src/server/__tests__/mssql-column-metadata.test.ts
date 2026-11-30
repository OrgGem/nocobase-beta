// SPDX-License-Identifier: Apache-2.0

import { Database } from '@nocobase/database';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MssqlIntrospector } from '../data-source/MssqlIntrospector';
import { MssqlCollectionManager } from '../data-source/MssqlCollectionManager';
import { MssqlExternalDataSource } from '../data-source/MssqlExternalDataSource';
import { MssqlComputedColumnError, installMssqlReadOnlyViewGuard } from '../data-source/mssql-read-only-view';
import { type MssqlBulkColumnRow } from '../data-source/mssql-bulk-introspection';

describe('MSSQL physical precision and computed metadata', () => {
  const databases: Database[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const db of databases.splice(0)) await db.close();
  });

  function database() {
    const db = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });
    databases.push(db);
    return db;
  }

  const rows: MssqlBulkColumnRow[] = ['decimal', 'numeric', 'money', 'smallmoney'].map((type, i) => ({
    table_name: 'invoices',
    column_name: type,
    data_type: type,
    max_length: 17,
    precision: i === 3 ? 10 : 19,
    scale: 4,
    is_nullable: false,
    is_identity: false,
    is_computed: i === 0,
    computed_definition: i === 0 ? '[qty]*[price]' : null,
    is_persisted: i === 0,
    default_value: null,
    column_comment: null,
  }));

  it('infers identical precision/scale and read-only computed fields in bulk and single-table loading', async () => {
    const db = database();
    vi.spyOn(db.sequelize, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      return (text.includes('FROM sys.columns') ? rows : []) as never;
    });
    const single = new MssqlIntrospector({ db });
    const bulk = new MssqlIntrospector({ db });
    await bulk.preloadAllColumns('dbo');
    const singleCollection = await single.getCollection({ tableInfo: { tableName: 'invoices', schema: 'dbo' } });
    const bulkCollection = await bulk.getCollection({ tableInfo: { tableName: 'invoices', schema: 'dbo' } });
    expect(singleCollection.fields).toEqual(bulkCollection.fields);
    expect(singleCollection.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'decimal',
          type: 'decimal',
          precision: 19,
          scale: 4,
          mssqlComputed: true,
          allowNull: true,
          readOnly: true,
          computedExpression: '[qty]*[price]',
          computedPersisted: true,
          uiSchema: expect.objectContaining({ 'x-read-pretty': true }),
        }),
        expect.objectContaining({ name: 'numeric', type: 'decimal', precision: 19, scale: 4 }),
        expect.objectContaining({ name: 'money', type: 'decimal', precision: 19, scale: 4 }),
        expect.objectContaining({ name: 'smallmoney', type: 'decimal', precision: 10, scale: 4 }),
      ]),
    );
  });

  it('keeps physical protection through persisted metadata merges and collection updates', () => {
    const db = database();
    const source = Object.create(MssqlExternalDataSource.prototype) as MssqlExternalDataSource;
    const physical = {
      name: 'invoices',
      tableName: 'invoices',
      fields: [
        {
          name: 'total',
          type: 'decimal',
          precision: 19,
          scale: 4,
          mssqlComputed: true,
          readOnly: true,
          allowNull: true,
          uiSchema: { 'x-read-pretty': true },
        },
      ],
    };
    const [merged] = source.mergeWithLoadedCollections([physical], {
      invoices: {
        name: 'invoices',
        fields: [{ name: 'total', type: 'decimal', mssqlComputed: false, readOnly: false }],
      },
    });
    const manager = new MssqlCollectionManager({ database: db });
    const collection = manager.defineCollection(merged);
    collection.updateOptions({
      name: 'invoices',
      fields: [
        { name: 'total', type: 'decimal', mssqlComputed: false, readOnly: false, uiSchema: { 'x-read-pretty': false } },
      ],
    });
    expect(collection.getField('total').options).toMatchObject({
      mssqlComputed: true,
      readOnly: true,
      uiSchema: { 'x-read-pretty': true },
    });
  });

  it('allows omitting computed columns but blocks model/relation writes, bulk writes, upsert and increment', async () => {
    const db = database();
    installMssqlReadOnlyViewGuard(db);
    const collection = db.collection({
      name: 'invoices',
      timestamps: false,
      fields: [
        { name: 'amount', type: 'decimal', precision: 19, scale: 4 },
        {
          name: 'total',
          field: 'computed_total',
          type: 'decimal',
          precision: 19,
          scale: 4,
          mssqlComputed: true,
          allowNull: true,
          readOnly: true,
        },
      ],
    });
    await db.sync();
    const Invoice = collection.model;
    const item = await Invoice.create({ amount: '0.1000' });
    expect(item.get('amount')).toBe('0.1000');
    const query = vi.spyOn(db.sequelize, 'query');
    const writes = [
      () => Invoice.create({ amount: '0.1', total: '2' }),
      () => Invoice.update({ total: '2' }, { where: { id: item.get('id') }, hooks: false }),
      () => Invoice.bulkCreate([{ amount: '0.1', total: '2' }], { hooks: false }),
      () => Invoice.upsert({ id: item.get('id'), amount: '0.1', total: '2' }),
      () => Invoice.increment('total', { where: { id: item.get('id') } }),
    ];
    for (const write of writes) {
      query.mockClear();
      await expect(write()).rejects.toBeInstanceOf(MssqlComputedColumnError);
      expect(query).not.toHaveBeenCalled();
    }
    await item.update({ amount: '0.2' });
    expect(item.get('amount')).toBe('0.2');
  });
});
