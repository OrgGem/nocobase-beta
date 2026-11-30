// SPDX-License-Identifier: Apache-2.0

import type { Database } from '@nocobase/database';
import { DataTypes } from 'sequelize';

interface Attribute {
  field?: string;
  mssqlComputed?: boolean;
  type?: { key?: string };
}

interface ModelLike {
  rawAttributes: Record<string, Attribute>;
  options?: { hasTrigger?: boolean };
}

interface DecimalQueryOptions {
  model?: ModelLike;
  attributes?: unknown[];
  returning?: boolean | string[];
  hasTrigger?: boolean;
  dataType?: { key?: string };
  mssqlDecimalAliases?: Record<string, string>;
  mssqlComputedUpdateFields?: string[];
}

interface UpdateInstance {
  constructor: ModelLike;
  dataValues: Record<string, unknown>;
}

interface ProjectionState {
  aliases: Record<string, string>;
  reserved: Set<string>;
  next: number;
}

interface JoinResult {
  attributes: { main: string[]; subQuery: string[] };
}

interface IncludeLike {
  as: string;
  model: ModelLike;
  through?: { as: string; model: ModelLike };
}

interface AliasPair {
  internalAs: string;
  externalAs: string;
}

interface ReturnValues {
  outputFragment: string;
  returningFragment: string;
  returnFields: string[];
}

interface Generator {
  quoteIdentifier(name: string): string;
  selectQuery(table: unknown, options: DecimalQueryOptions, model?: ModelLike): string;
  escapeAttributes(attributes: unknown[], options: DecimalQueryOptions, alias?: string): string[];
  generateInclude(include: IncludeLike, parent: AliasPair, top: { names: { name: unknown; as: string } }): JoinResult;
  generateThroughJoin(include: IncludeLike, alias: AliasPair, ...args: unknown[]): JoinResult;
  generateReturnValues(attributes: Record<string, Attribute>, options: DecimalQueryOptions): ReturnValues;
  upsertQuery(
    table: unknown,
    insert: unknown,
    update: unknown,
    where: unknown,
    model: ModelLike,
    options: DecimalQueryOptions,
  ): string;
}

interface QueryInstance {
  options: DecimalQueryOptions;
  instance?: UpdateInstance;
  isUpdateQuery(): boolean;
  formatResults(rows: Record<string, unknown>[], count: number): unknown;
  handleSelectQuery(rows: Record<string, unknown>[]): unknown;
}

const INSTALLED = Symbol('mssqlExactDecimals');

function createState(options: DecimalQueryOptions, attributes: Record<string, Attribute> = {}): ProjectionState {
  const aliases: Record<string, string> = {};
  options.mssqlDecimalAliases = aliases;
  return {
    aliases,
    next: 0,
    reserved: new Set([
      ...Object.keys(attributes),
      ...Object.values(attributes).flatMap((attribute) => (attribute.field ? [attribute.field] : [])),
      ...(options.attributes || []).flatMap((attribute) =>
        typeof attribute === 'string' ? [attribute] : Array.isArray(attribute) ? [String(attribute[1])] : [],
      ),
    ]),
  };
}

function unquote(identifier: string): string {
  return identifier.slice(1, -1).replace(/\]\]/g, ']');
}

function decimalExpressions(generator: Generator, model: ModelLike | undefined, qualifier?: string): Set<string> {
  const result = new Set<string>();
  for (const [name, attribute] of Object.entries(model?.rawAttributes || {})) {
    if (attribute.type?.key !== 'DECIMAL') continue;
    const column = generator.quoteIdentifier(attribute.field || name);
    if (qualifier) result.add(`${generator.quoteIdentifier(qualifier)}.${column}`);
    else result.add(column);
  }
  return result;
}

function isDecimalExpression(expression: string, columns: Set<string>): boolean {
  if (columns.has(expression)) return true;
  const aggregate = /^(?:SUM|AVG|MIN|MAX|DISTINCT)\((.*)\)$/i.exec(expression);
  return Boolean(aggregate && isDecimalExpression(aggregate[1], columns));
}

function shadowProjection(generator: Generator, state: ProjectionState, expression: string, target: string): string {
  let alias: string;
  do {
    alias = `__nb_mssql_decimal_${state.next++}`;
  } while (state.reserved.has(alias));
  state.aliases[alias] = target;
  // Style 2 preserves all four MONEY/SMALLMONEY decimals; DECIMAL/NUMERIC retain their native scale.
  return `CONVERT(VARCHAR(80), ${expression}, 2) AS ${generator.quoteIdentifier(alias)}`;
}

function appendProjections(generator: Generator, state: ProjectionState, projections: string[], columns: Set<string>) {
  const additions: string[] = [];
  for (const projection of projections) {
    const alias = / AS (\[(?:[^\]]|\]\])*\])$/i.exec(projection);
    const expression = alias ? projection.slice(0, alias.index) : projection;
    if (!isDecimalExpression(expression, columns)) continue;
    const column = /(\[(?:[^\]]|\]\])*\])$/.exec(expression);
    const target = alias ? unquote(alias[1]) : column ? unquote(column[1]) : undefined;
    if (target) additions.push(shadowProjection(generator, state, expression, target));
  }
  return [...projections, ...additions];
}

/** Restore exact values before Sequelize groups joined rows, hydrates instances or processes OUTPUT results. */
export function restoreMssqlDecimals(rows: Record<string, unknown>[], aliases?: Record<string, string>): void {
  const entries = Object.entries(aliases || {});
  if (!entries.length) return;
  for (const row of rows) {
    for (const [alias, target] of entries) {
      if (Object.prototype.hasOwnProperty.call(row, alias)) {
        row[target] = row[alias];
        delete row[alias];
      }
    }
  }
}

/** Instance-local Sequelize 6 adaptation: keep native expressions for numeric ordering, joins and predicates. */
export function installMssqlDecimalSupport(database: Database): void {
  if (database.sequelize?.getDialect() !== 'mssql') return;
  const sequelize = database.sequelize as unknown as {
    dialect: {
      [INSTALLED]?: boolean;
      queryGenerator: Generator;
      Query: new (...args: unknown[]) => QueryInstance;
    };
    getQueryInterface(): {
      rawSelect(table: unknown, options: DecimalQueryOptions, selector: string, model: ModelLike): Promise<unknown>;
      update(
        instance: UpdateInstance,
        table: unknown,
        values: unknown,
        identifier: unknown,
        options: DecimalQueryOptions,
      ): Promise<unknown>;
    };
  };
  const dialect = sequelize.dialect;
  if (dialect[INSTALLED]) return;
  dialect[INSTALLED] = true;
  const generator = dialect.queryGenerator;
  let active: { state: ProjectionState; model?: ModelLike } | undefined;
  const selectQuery = generator.selectQuery;
  generator.selectQuery = function (table, options, model) {
    const previous = active;
    const state = previous?.state ?? createState(options, model?.rawAttributes);
    active = { state, model };
    try {
      return selectQuery.call(this, table, options, model);
    } finally {
      active = previous;
    }
  };
  const escapeAttributes = generator.escapeAttributes;
  generator.escapeAttributes = function (attributes, options, alias) {
    const projections = escapeAttributes.call(this, attributes, options, alias);
    if (!active || !projections) return projections;
    const columns = decimalExpressions(this, active.model);
    for (const expression of decimalExpressions(this, active.model, alias ? unquote(alias) : undefined)) {
      columns.add(expression);
    }
    return appendProjections(this, active.state, projections, columns);
  };
  const generateInclude = generator.generateInclude;
  generator.generateInclude = function (include, parent, top) {
    const result = generateInclude.call(this, include, parent, top);
    if (!active) return result;
    const alias =
      top.names.name !== parent.externalAs && top.names.as !== parent.externalAs
        ? `${parent.internalAs}->${include.as}`
        : include.as;
    const columns = decimalExpressions(this, include.model, alias);
    result.attributes.main = appendProjections(this, active.state, result.attributes.main, columns);
    result.attributes.subQuery = appendProjections(this, active.state, result.attributes.subQuery, columns);
    return result;
  };
  const generateThroughJoin = generator.generateThroughJoin;
  generator.generateThroughJoin = function (include, alias, ...args) {
    const result = generateThroughJoin.call(this, include, alias, ...args);
    if (active && include.through) {
      const columns = decimalExpressions(this, include.through.model, `${alias.internalAs}->${include.through.as}`);
      result.attributes.main = appendProjections(this, active.state, result.attributes.main, columns);
    }
    return result;
  };
  const generateReturnValues = generator.generateReturnValues;
  generator.generateReturnValues = function (attributes, options) {
    const result = generateReturnValues.call(this, attributes, options);
    const state = createState(options, attributes);
    const model = { rawAttributes: attributes || {} };
    const columns = decimalExpressions(this, model);
    const extra = result.returnFields
      .filter((field) => columns.has(field))
      .map((field) => shadowProjection(this, state, options.hasTrigger ? field : `INSERTED.${field}`, unquote(field)));
    if (extra.length) {
      if (options.hasTrigger) result.returningFragment = `; SELECT *, ${extra.join(', ')} FROM @tmp`;
      else result.outputFragment += `, ${extra.join(', ')}`;
    }
    return result;
  };
  const upsertQuery = generator.upsertQuery;
  generator.upsertQuery = function (table, insert, update, where, model, options) {
    const sql = upsertQuery.call(this, table, insert, update, where, model, options);
    const state = createState(options, model.rawAttributes);
    const extra = [...decimalExpressions(this, model)].map((field) =>
      shadowProjection(this, state, `INSERTED.${field}`, unquote(field)),
    );
    return extra.length
      ? sql.replace('OUTPUT $action, INSERTED.*;', `OUTPUT $action, INSERTED.*, ${extra.join(', ')};`)
      : sql;
  };
  const queryInterface = sequelize.getQueryInterface();
  const update = queryInterface.update;
  queryInterface.update = function (instance, table, values, identifier, options) {
    const attributes = instance.constructor.rawAttributes;
    const computed = Object.keys(attributes).filter(
      (name) => attributes[name].mssqlComputed && Object.prototype.hasOwnProperty.call(instance.dataValues, name),
    );
    if (!computed.length) return update.call(this, instance, table, values, identifier, options);
    const columns = computed.map((name) => attributes[name].field || name);
    return update.call(this, instance, table, values, identifier, {
      ...options,
      returning:
        // Sequelize 6 needs all attribute types to declare OUTPUT INTO's temporary table for triggers.
        options.returning === true || options.hasTrigger || instance.constructor.options?.hasTrigger
          ? true
          : [...new Set([...(Array.isArray(options.returning) ? options.returning : []), ...columns])],
      mssqlComputedUpdateFields: computed,
    });
  };
  const rawSelect = queryInterface.rawSelect;
  queryInterface.rawSelect = function (table, options, selector, model) {
    // Sequelize's rawSelect otherwise calls parseFloat even after SQL returned an exact string.
    const exactOptions = options.dataType?.key === 'DECIMAL' ? { ...options, dataType: DataTypes.STRING() } : options;
    return rawSelect.call(this, table, exactOptions, selector, model);
  };
  const BaseQuery = dialect.Query;
  dialect.Query = class MssqlExactDecimalQuery extends BaseQuery {
    formatResults(rows: Record<string, unknown>[], count: number) {
      restoreMssqlDecimals(rows, this.options.mssqlDecimalAliases);
      // Sequelize 6 ignores OUTPUT rows for instance UPDATE; refresh only computed attributes already selected by the caller.
      if (this.isUpdateQuery() && this.instance && rows[0]) {
        for (const name of this.options.mssqlComputedUpdateFields || []) {
          const column = this.instance.constructor.rawAttributes[name].field || name;
          if (Object.prototype.hasOwnProperty.call(rows[0], column)) this.instance.dataValues[name] = rows[0][column];
        }
      }
      return super.formatResults(rows, count);
    }

    handleSelectQuery(rows: Record<string, unknown>[]) {
      // The streaming repository feeds raw rows directly into this method, bypassing formatResults.
      restoreMssqlDecimals(rows, this.options.mssqlDecimalAliases);
      return super.handleSelectQuery(rows);
    }
  };
}
