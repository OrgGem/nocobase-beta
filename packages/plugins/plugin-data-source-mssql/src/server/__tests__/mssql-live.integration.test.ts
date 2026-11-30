// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import { Database, type Model } from '@nocobase/database';
import { Op, QueryTypes } from 'sequelize';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatDatabaseOptions, MssqlExternalDataSource } from '../data-source/MssqlExternalDataSource';
import { MssqlIntrospector } from '../data-source/MssqlIntrospector';
import { MssqlRepository } from '../data-source/MssqlRepository';
import { MssqlComputedColumnError } from '../data-source/mssql-read-only-view';
import { MssqlDialect } from '../dialects/mssql-dialect';

Database.registerDialect(MssqlDialect);

// Opt-in: requires CREATE/DROP DATABASE rights. Only the randomly named database created here is removed.
describe.runIf(process.env.MSSQL_INTEGRATION === '1')('MSSQL real-server decimal and computed integration', () => {
  const databaseName = `nb_mssql_integration_${randomUUID().replace(/-/g, '')}`;
  const exact = '999999999999999999999999999999.12345678';
  const tiny = '0.00000000000000000000000000000000000001';
  let admin: Database;
  let source: MssqlExternalDataSource;
  let db: Database;
  let created = false;

  function model(name = 'amounts') {
    return db.getCollection(name).model;
  }

  beforeAll(async () => {
    if (!process.env.MSSQL_TEST_HOST || !process.env.MSSQL_TEST_PASSWORD) {
      throw new Error('Set MSSQL_TEST_HOST and MSSQL_TEST_PASSWORD to a disposable SQL Server test instance');
    }
    const connection = {
      host: process.env.MSSQL_TEST_HOST,
      port: Number(process.env.MSSQL_TEST_PORT || 1433),
      username: process.env.MSSQL_TEST_USER || 'sa',
      password: process.env.MSSQL_TEST_PASSWORD,
      schema: 'dbo',
      encrypt: process.env.MSSQL_TEST_ENCRYPT === 'true',
      trustServerCertificate: true,
      logging: false as const,
      pool: { min: 0, max: 3 },
    };
    admin = new Database(formatDatabaseOptions({ ...connection, database: 'master' }));
    await admin.sequelize.authenticate();
    const [version] = await admin.sequelize.query<{ version: string }>(
      "SELECT CAST(SERVERPROPERTY('ProductVersion') AS VARCHAR(40)) AS version",
      { type: QueryTypes.SELECT },
    );
    console.info(`Live SQL Server ${version.version}; isolated database ${databaseName}`);
    await admin.sequelize.query(`CREATE DATABASE [${databaseName}]`);
    created = true;
    source = new MssqlExternalDataSource({
      ...connection,
      name: 'mssql-live-integration',
      database: databaseName,
      fullTextSearchMode: 'off',
    });
    db = source.collectionManager.db;
    await db.sequelize.query(`
      CREATE TABLE dbo.amounts (
        id INT NOT NULL PRIMARY KEY,
        amount DECIMAL(38,8) NULL,
        tiny NUMERIC(38,38) NULL,
        money_value MONEY NULL,
        small_money SMALLMONEY NULL,
        qty INT NOT NULL DEFAULT 2,
        base_price DECIMAL(19,4) NOT NULL DEFAULT 0,
        total AS CONVERT(DECIMAL(28,4), qty * base_price) PERSISTED,
        virtual_total AS CONVERT(DECIMAL(28,4), qty * base_price)
      );
      CREATE TABLE dbo.lines (id INT NOT NULL PRIMARY KEY, invoice_id INT REFERENCES dbo.amounts(id), amount DECIMAL(38,8));
      CREATE TABLE dbo.unkeyed (amount DECIMAL(38,8));
      CREATE TABLE dbo.triggered (id INT NOT NULL PRIMARY KEY, amount DECIMAL(38,8), mirrored AS amount);
      INSERT dbo.amounts (id, amount, tiny, money_value, small_money, base_price) VALUES
        (1, '${exact}', '${tiny}', '922337203685477.5807', '214748.3647', '12.3456'),
        (2, '2', NULL, '-922337203685477.5808', '-214748.3648', '0'),
        (3, '10', NULL, '0.0001', '0.0001', '0'),
        (4, '-${exact}', '-${tiny}', NULL, NULL, '0'),
        (5, NULL, NULL, NULL, NULL, '0'),
        (6, '9007199254740993.12345678', NULL, NULL, NULL, '0'),
        (7, '0.00000002', NULL, NULL, NULL, '0');
      INSERT dbo.lines VALUES (1, 1, '-${exact}');
      INSERT dbo.unkeyed VALUES ('${exact}'), ('-${exact}'), (NULL);
    `);
    await db.sequelize.query(
      `CREATE TRIGGER dbo.triggered_noop ON dbo.triggered AFTER INSERT, UPDATE AS BEGIN SET NOCOUNT ON; END`,
    );
    await source.load();
    for (const name of ['amounts', 'lines', 'unkeyed', 'triggered']) {
      expect(db.getCollection(name), `${name} must be introspected by the real datasource`).toBeDefined();
    }
  }, 90000);

  afterAll(async () => {
    try {
      await source?.close();
    } finally {
      try {
        if (created && /^nb_mssql_integration_[a-f0-9]{32}$/.test(databaseName)) {
          await admin.sequelize.query(
            `ALTER DATABASE [${databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${databaseName}]`,
          );
        }
      } finally {
        await admin?.close();
      }
    }
  }, 60000);

  it('proves the native driver loses digits while model/repository reads preserve all 38 digits and NULL', async () => {
    const [raw] = await db.sequelize.query<{ amount: number; exact: string }>(
      'SELECT amount, CONVERT(VARCHAR(80), amount, 2) AS exact FROM dbo.amounts WHERE id=1',
      { type: QueryTypes.SELECT },
    );
    expect(typeof raw.amount).toBe('number');
    expect(String(raw.amount)).not.toBe(exact);
    expect(raw.exact).toBe(exact);
    const rows = await db.getRepository('amounts').find({ filter: { id: { $in: [1, 4, 5] } }, sort: ['id'] });
    expect(rows.map((row: Model) => row.get('amount'))).toEqual([exact, `-${exact}`, null]);
    expect(rows.map((row: Model) => row.get('tiny'))).toEqual([tiny, `-${tiny}`, null]);
    expect(rows[0].get('total')).toBe('24.6912');
    expect(rows[0].toJSON()).not.toHaveProperty('__nb_mssql_decimal_0');
  });

  it('preserves all four MONEY/SMALLMONEY digits including their positive and negative boundaries', async () => {
    const rows = await model().findAll({ where: { id: [1, 2, 3] }, order: [['id', 'ASC']] });
    expect(rows.map((row) => row.get('money_value'))).toEqual([
      '922337203685477.5807',
      '-922337203685477.5808',
      '0.0001',
    ]);
    expect(rows.map((row) => row.get('small_money'))).toEqual(['214748.3647', '-214748.3648', '0.0001']);
  });

  it('retains numeric ordering and exact equality filtering', async () => {
    const rows = await model().findAll({ where: { id: [1, 2, 3] }, order: [['amount', 'ASC']], limit: 3 });
    expect(rows.map((row) => row.get('id'))).toEqual([2, 3, 1]);
    const match = await model().findOne({ where: { amount: exact } });
    expect(match.get('id')).toBe(1);
  });

  it('returns exact SUM/AVG/MIN/MAX and grouped aggregates', async () => {
    const options = { where: { id: [6, 7] } };
    expect(await model().sum('amount', options)).toBe('9007199254740993.12345680');
    expect(await model().aggregate('amount', 'avg', options)).toBe('4503599627370496.56172840');
    expect(await model().min('amount', options)).toBe('0.00000002');
    expect(await model().max('amount', options)).toBe('9007199254740993.12345678');
    expect(await model().aggregate('amount', 'sum', { ...options, distinct: true })).toBe('9007199254740993.12345680');
    const grouped = { ...options, group: ['qty'], plain: false };
    expect(await model().aggregate('amount', 'sum', grouped)).toEqual([{ qty: 2, sum: '9007199254740993.12345680' }]);
  });

  it('preserves eager-loaded decimals through pagination and a join', async () => {
    model().hasMany(model('lines'), { as: 'detailLines', foreignKey: 'invoice_id' });
    const rows = await model().findAll({
      where: { id: 1 },
      include: [{ model: model('lines'), as: 'detailLines' }],
      limit: 1,
      order: [['amount', 'ASC']],
    });
    expect(rows[0].get('amount')).toBe(exact);
    const lines = rows[0].get('detailLines') as Model[];
    expect(lines[0].get('amount')).toBe(`-${exact}`);
  });

  it('preserves strings when exporting an unkeyed table via actual Tedious streaming', async () => {
    const repository = db.getRepository('unkeyed') as MssqlRepository;
    const values: unknown[] = [];
    await repository.chunk({
      chunkSize: 1,
      sort: ['amount'],
      async callback(rows: Model[]) {
        values.push(...rows.map((row) => row.get('amount')));
      },
    });
    expect(values).toEqual([null, `-${exact}`, exact]);
  });

  it('imports precision/scale and computed metadata consistently from single and bulk catalog queries', async () => {
    const single = new MssqlIntrospector({ db });
    const description = await single.getCollection({ tableInfo: { tableName: 'amounts', schema: 'dbo' } });
    const fields = new Map(description.fields.map((field) => [field.name, field]));
    for (const [name, precision, scale] of [
      ['amount', 38, 8],
      ['tiny', 38, 38],
      ['money_value', 19, 4],
      ['small_money', 10, 4],
      ['base_price', 19, 4],
    ] as const) {
      expect(fields.get(name)).toMatchObject({ type: 'decimal', precision, scale });
      expect(db.getCollection('amounts').getField(name).options).toMatchObject({ precision, scale });
    }
    for (const name of ['total', 'virtual_total']) {
      const expected = {
        precision: 28,
        scale: 4,
        mssqlComputed: true,
        readOnly: true,
        allowNull: true,
        computedPersisted: name === 'total',
        uiSchema: { 'x-read-pretty': true },
      };
      expect(fields.get(name)).toMatchObject(expected);
      expect(db.getCollection('amounts').getField(name).options).toMatchObject(expected);
      expect(fields.get(name).computedExpression).toContain('[qty]*[base_price]');
    }
  });

  it('round-trips decimal strings through INSERT/UPDATE/bulk INSERT/MERGE OUTPUT', async () => {
    const values = { amount: exact, tiny, base_price: '12.3456', qty: 3 };
    const createdRow = await model().create({ id: 10, ...values });
    expect(createdRow.get('amount')).toBe(exact);
    expect(createdRow.get('total')).toBe('37.0368');
    const [, updated] = await model().update({ amount: `-${exact}` }, { where: { id: 10 }, returning: true });
    expect(updated[0].get('amount')).toBe(`-${exact}`);
    const bulk = await model().bulkCreate([{ id: 11, ...values }], { returning: true });
    expect(bulk[0].get('amount')).toBe(exact);
    const [upserted] = await model().upsert({ id: 11, ...values, amount: `-${exact}` });
    expect(upserted.get('amount')).toBe(`-${exact}`);
    const stored = await model().findByPk(11);
    expect(stored.get('amount')).toBe(`-${exact}`);
    expect(stored.get('tiny')).toBe(tiny);
  });

  it('preserves OUTPUT INTO precision for a table with a real trigger', async () => {
    const Triggered = model('triggered');
    Triggered.options.hasTrigger = true;
    const row = await Triggered.create({ id: 1, amount: exact });
    expect(row.get('amount')).toBe(exact);
    const [, updated] = await Triggered.update({ amount: `-${exact}` }, { where: { id: 1 }, returning: true });
    expect(updated[0].get('amount')).toBe(`-${exact}`);
  });

  it('returns fresh persisted and virtual computed values directly from repository update', async () => {
    await model().create({ id: 30, amount: exact, qty: 3, base_price: '12.3456' });
    const repository = db.getRepository('amounts');
    const rows = await repository.update({ filterByTk: 30, values: { qty: 4 } });
    expect(rows[0].get('total')).toBe('49.3824');
    expect(rows[0].get('virtual_total')).toBe('49.3824');
    expect(rows[0].get('amount')).toBe(exact);
  });

  it('refreshes computed values inside the write transaction with hooks disabled and preserves rollback', async () => {
    await model().create({ id: 31, qty: 2, base_price: '900719925474099.1234' });
    const transaction = await db.sequelize.transaction();
    try {
      const rows = await db.getRepository('amounts').update({
        filterByTk: 31,
        values: { qty: 3 },
        hooks: false,
        transaction,
      });
      expect(rows[0].get('total')).toBe('2702159776422297.3702');
      expect(rows[0].get('virtual_total')).toBe('2702159776422297.3702');
    } finally {
      await transaction.rollback();
    }
    expect((await model().findByPk(31)).get('total')).toBe('1801439850948198.2468');
  });

  it('does not expose unselected computed fields and preserves bulk update counts', async () => {
    await model().create({ id: 32, qty: 2, base_price: '12.3456' });
    const row = await model().findByPk(32, { attributes: ['id', 'qty'] });
    await row.update({ qty: 3 }, { hooks: false });
    expect(row.toJSON()).toEqual({ id: 32, qty: 3 });
    expect(
      await db.getRepository('amounts').update({
        filterByTk: 32,
        values: { qty: 4 },
        individualHooks: false,
      }),
    ).toBe(1);
  });

  it('refreshes computed physical-column aliases and updateMany responses', async () => {
    await model().bulkCreate([
      { id: 33, qty: 2, base_price: '12.3456' },
      { id: 34, qty: 2, base_price: '12.3456' },
    ]);
    const updated = await db.getRepository('amounts').updateMany({
      records: [
        { id: 33, qty: 3 },
        { id: 34, qty: 4 },
      ],
    });
    expect(updated.map((rows: Model[]) => rows[0].get('total'))).toEqual(['37.0368', '49.3824']);
    await db.sequelize.query(
      'CREATE TABLE dbo.aliased_amounts (id int PRIMARY KEY, qty int, total AS CONVERT(decimal(28,4), qty * 12.3456)); INSERT INTO dbo.aliased_amounts (id, qty) VALUES (33, 3)',
    );
    const aliased = db.collection({
      name: 'aliased_amounts',
      tableName: 'aliased_amounts',
      timestamps: false,
      autoGenId: false,
      fields: [
        { name: 'id', type: 'integer', primaryKey: true },
        { name: 'qty', type: 'integer' },
        {
          name: 'computedTotal',
          field: 'total',
          type: 'decimal',
          precision: 28,
          scale: 4,
          mssqlComputed: true,
          readOnly: true,
        },
      ],
    });
    const row = await aliased.model.findByPk(33);
    await row.update({ qty: 5 });
    expect(row.get('computedTotal')).toBe('61.7280');
    expect(row.toJSON()).not.toHaveProperty('total');
  });

  it('refreshes instance computed values with a real trigger using OUTPUT INTO', async () => {
    const Triggered = model('triggered');
    Triggered.options.hasTrigger = true;
    const row = await Triggered.create({ id: 2, amount: exact });
    expect(row.get('mirrored')).toBe(exact);
    await row.update({ amount: `-${exact}` });
    expect(row.get('mirrored')).toBe(`-${exact}`);
    await row.update({ amount: null });
    expect(row.get('mirrored')).toBeNull();
  });

  it('rejects explicit computed writes before SQL while allowing base-column writes and recomputation', async () => {
    const query = vi.spyOn(db.sequelize, 'query');
    try {
      const writes = [
        () => model().create({ id: 20, qty: 2, base_price: '1.2345', total: '99' }),
        () => model().update({ total: '99' }, { where: { id: 1 }, hooks: false }),
        () => model().update({ virtual_total: '99' }, { where: { id: 1 }, hooks: false }),
        () => model().bulkCreate([{ id: 21, qty: 2, base_price: '1.2345', total: '99' }], { hooks: false }),
        () => model().upsert({ id: 1, total: '99' }),
        () => model().increment('total', { where: { id: 1 } }),
      ];
      for (const write of writes) {
        query.mockClear();
        await expect(write()).rejects.toBeInstanceOf(MssqlComputedColumnError);
        expect(query).not.toHaveBeenCalled();
      }
    } finally {
      query.mockRestore();
    }
    await model().update({ qty: 4 }, { where: { id: 1 } });
    const row = await model().findByPk(1);
    expect(row.get('total')).toBe('49.3824');
    expect(row.get('virtual_total')).toBe('49.3824');
    expect(await model().count({ where: { id: { [Op.in]: [20, 21] } } })).toBe(0);
  });
});
