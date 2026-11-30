// SPDX-License-Identifier: Apache-2.0

import { Database } from '@nocobase/database';
import { DataTypes, QueryTypes } from 'sequelize';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMssqlDecimalSupport } from '../data-source/mssql-decimal';
import { MssqlDialect } from '../dialects/mssql-dialect';

Database.registerDialect(MssqlDialect);
const exact = '123456789012345678.9012';

interface QueryOptions {
  mssqlDecimalAliases?: Record<string, string>;
  type?: string;
  [key: string]: unknown;
}

describe('MSSQL exact decimal transport through Sequelize 6', () => {
  let db: Database;
  let sql: string;
  let lastOptions: QueryOptions;
  let bindings: unknown[];
  let wireRows: Record<string, unknown>[];

  beforeEach(() => {
    db = new Database({ dialect: 'mssql', logging: false });
    installMssqlDecimalSupport(db);
    wireRows = [{ id: 1, amount: Number(exact) }];
    vi.spyOn(db.sequelize, 'query').mockImplementation(async (statement, options) => {
      sql = typeof statement === 'string' ? statement : statement.query;
      bindings = Object.values((typeof statement === 'object' && (statement as { bind?: object }).bind) || {});
      lastOptions = options as QueryOptions;
      const rows = wireRows.map((row) => {
        const result = { ...row };
        for (const [alias, target] of Object.entries(lastOptions.mssqlDecimalAliases || {})) {
          result[alias] = row[target] === null ? null : typeof row[target] === 'string' ? row[target] : exact;
          if (typeof row[target] === 'string') result[target] = Number(row[target]);
        }
        return result;
      });
      const dialect = (
        db.sequelize as unknown as {
          dialect: {
            Query: new (...args: unknown[]) => { sql: string; formatResults(rows: unknown[], count: number): unknown };
          };
        }
      ).dialect;
      const instance = lastOptions.instance as { constructor: unknown } | undefined;
      const query = new dialect.Query({}, db.sequelize, {
        ...options,
        model: lastOptions.model || instance?.constructor,
      });
      query.sql = sql;
      return query.formatResults(rows, rows.length) as never;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.close();
  });

  function model() {
    return db.sequelize.define(
      'invoice',
      { id: { type: DataTypes.INTEGER, primaryKey: true }, amount: DataTypes.DECIMAL(38, 4) },
      { timestamps: false },
    );
  }

  it('restores strings and NULL before model hydration while keeping numeric filtering and ordering', async () => {
    const Invoice = model();
    wireRows.push({ id: 2, amount: null });
    const rows = await Invoice.findAll({ where: { amount: exact }, order: [['amount', 'ASC']] });
    expect(rows.map((row) => row.get('amount'))).toEqual([exact, null]);
    expect(sql).toContain('CONVERT(VARCHAR(80), [amount], 2)');
    expect(sql).toContain('ORDER BY [invoice].[amount] ASC');
    expect(sql).toContain(exact);
    expect(Object.keys(rows[0].get())).toEqual(['id', 'amount']);
  });

  it('handles renamed columns, aliases and a user column colliding with the transport prefix', async () => {
    const Invoice = db.sequelize.define(
      'invoice',
      {
        amount: { type: DataTypes.DECIMAL(38, 4), field: 'stored_amount' },
        __nb_mssql_decimal_0: DataTypes.STRING,
      },
      { timestamps: false },
    );
    wireRows = [{ amount: Number(exact), __nb_mssql_decimal_0: 'business value' }];
    const rows = await Invoice.findAll({ attributes: ['amount', '__nb_mssql_decimal_0'], raw: true });
    expect(sql).toContain('CONVERT(VARCHAR(80), [stored_amount], 2)');
    expect(rows[0]).toEqual({ amount: exact, __nb_mssql_decimal_0: 'business value' });
  });

  it('preserves decimal SUM/AVG/MIN/MAX including DISTINCT and grouped results without parseFloat', async () => {
    const Invoice = model();
    for (const method of ['sum', 'avg', 'min', 'max']) {
      wireRows = [{ [method]: Number(exact) }];
      expect(await Invoice.aggregate('amount', method, { distinct: true })).toBe(exact);
      expect(sql).toMatch(/CONVERT\(VARCHAR\(80\), (sum|avg|min|max)\(DISTINCT\(\[amount\]\)\), 2\)/);
    }
    wireRows = [{ id: 1, sum: Number(exact) }];
    const grouped = { group: ['id'], plain: false };
    expect(await Invoice.aggregate('amount', 'sum', grouped)).toEqual([{ id: 1, sum: exact }]);
  });

  it('keeps native columns inside pagination subqueries and restores eager-loaded decimals', async () => {
    const Invoice = model();
    const Line = db.sequelize.define('line', { amount: DataTypes.DECIMAL(38, 4) }, { timestamps: false });
    Invoice.hasMany(Line, { as: 'lines', foreignKey: 'invoiceId' });
    wireRows = [{ id: 1, amount: Number(exact), 'lines.id': 2, 'lines.amount': Number(exact), 'lines.invoiceId': 1 }];
    const rows = await Invoice.findAll({
      include: [{ model: Line, as: 'lines' }],
      limit: 10,
      order: [['amount', 'ASC']],
    });
    expect(sql).toContain('SELECT [invoice].*');
    expect(sql).toContain('CONVERT(VARCHAR(80), [invoice].[amount], 2)');
    expect(sql).toContain('CONVERT(VARCHAR(80), [lines].[amount], 2)');
    expect(sql).toContain('ORDER BY [invoice].[amount] ASC');
    expect(rows[0].get('amount')).toBe(exact);
    const lines = rows[0].get('lines') as Array<{ get(name: string): unknown }>;
    expect(lines[0].get('amount')).toBe(exact);
  });

  it('preserves decimal OUTPUT on create/update/bulkCreate and MERGE upsert', async () => {
    const Invoice = model();
    const instance = await Invoice.create({ id: 1, amount: exact });
    expect(instance.get('amount')).toBe(exact);
    expect(bindings).toContain(exact);
    expect(sql).toContain('CONVERT(VARCHAR(80), INSERTED.[amount], 2)');
    expect(sql).toContain('INSERT');
    wireRows = [{ id: 1, amount: Number(exact) }];
    const [, updated] = await Invoice.update({ amount: exact }, { where: { id: 1 }, returning: true });
    expect(updated[0].get('amount')).toBe(exact);
    const bulk = await Invoice.bulkCreate([{ id: 1, amount: exact }], { returning: true });
    expect(bulk[0].get('amount')).toBe(exact);
    wireRows = [{ $action: 'UPDATE', id: 1, amount: Number(exact) }];
    const [upserted] = await Invoice.upsert({ id: 1, amount: exact });
    expect(upserted.get('amount')).toBe(exact);
    expect(sql).toContain('OUTPUT $action, INSERTED.*, CONVERT(VARCHAR(80), INSERTED.[amount], 2)');
  });

  it('casts the final trigger-table SELECT without changing OUTPUT INTO column counts', async () => {
    const Invoice = model();
    Invoice.options.hasTrigger = true;
    await Invoice.create({ id: 1, amount: exact });
    expect(sql).toContain('OUTPUT INSERTED.[id],INSERTED.[amount] INTO @tmp');
    expect(sql).toContain('SELECT *, CONVERT(VARCHAR(80), [amount], 2)');
  });

  it('restores direct streaming hydration and installs only once per datasource', async () => {
    const Invoice = model();
    installMssqlDecimalSupport(db);
    await Invoice.findAll();
    expect(Object.keys(lastOptions.mssqlDecimalAliases)).toHaveLength(1);
    const dialect = (
      db.sequelize as unknown as {
        dialect: { Query: new (...args: unknown[]) => { handleSelectQuery(rows: unknown[]): unknown } };
      }
    ).dialect;
    const query = new dialect.Query({}, db.sequelize, { ...lastOptions, type: QueryTypes.SELECT, raw: true });
    const [alias] = Object.keys(lastOptions.mssqlDecimalAliases);
    expect(query.handleSelectQuery([{ amount: Number(exact), [alias]: exact }])).toEqual([{ amount: exact }]);
  });

  it.each(['0.00000000000000000000000000000000000001', '-999999999999999999999999999999.12345678', '0.0000'])(
    'keeps all decimal digits for %s',
    async (value) => {
      wireRows = [{ id: 1, amount: value }];
      expect((await model().findOne()).get('amount')).toBe(value);
    },
  );

  it('restores nested includes and through-table decimals before hydration', async () => {
    const Invoice = model();
    const Line = db.sequelize.define('line', { amount: DataTypes.DECIMAL(38, 4) }, { timestamps: false });
    const Product = db.sequelize.define('product', { price: DataTypes.DECIMAL(38, 4) }, { timestamps: false });
    const Link = db.sequelize.define('link', { fee: DataTypes.DECIMAL(38, 4) }, { timestamps: false });
    Invoice.hasMany(Line, { as: 'lines' });
    Line.belongsTo(Product, { as: 'product' });
    Invoice.belongsToMany(Product, { as: 'products', through: Link });
    wireRows = [
      {
        id: 1,
        amount: Number(exact),
        'lines.id': 2,
        'lines.amount': Number(exact),
        'lines.product.id': 3,
        'lines.product.price': Number(exact),
        'products.id': 3,
        'products.price': Number(exact),
        'products.link.fee': Number(exact),
      },
    ];
    const result = await Invoice.findAll({
      include: [
        { model: Line, as: 'lines', include: [{ model: Product, as: 'product' }] },
        { model: Product, as: 'products' },
      ],
      raw: true,
    });
    expect(sql).toContain('CONVERT(VARCHAR(80), [lines->product].[price], 2)');
    expect(sql).toContain('CONVERT(VARCHAR(80), [products->link].[fee], 2)');
    expect(result[0]).toMatchObject({ 'lines.product.price': exact, 'products.link.fee': exact });
    expect(Object.keys(result[0]).some((key) => key.startsWith('__nb_mssql_decimal_'))).toBe(false);
  });

  it('keeps separate eager loads and decimal COUNT numeric', async () => {
    const Invoice = model();
    wireRows = [{ count: 2 }];
    expect(await Invoice.count({ col: 'amount' })).toBe(2);
    expect(sql).not.toContain('CONVERT');
    const Line = db.sequelize.define('line', { amount: DataTypes.DECIMAL(38, 4) }, { timestamps: false });
    Invoice.hasMany(Line, { as: 'lines', foreignKey: 'invoiceId' });
    wireRows = [{ id: 1, invoiceId: 1, amount: Number(exact) }];
    const rows = await Invoice.findAll({ include: [{ model: Line, as: 'lines', separate: true }] });
    const lines = rows[0].get('lines') as Array<{ get(name: string): unknown }>;
    expect(lines[0].get('amount')).toBe(exact);
  });
});
