// SPDX-License-Identifier: Apache-2.0

import { Database } from '@nocobase/database';
import { Application } from '@nocobase/server';

export interface ValidatedTableSpec {
  tableName: string;
  sortColumn: string;
  columns: string[];
}

export interface SchemaValidationResult {
  isValid: boolean;
  errors: string[];
  tables: ValidatedTableSpec[];
}

interface RawTableColumnDescription {
  type?: string;
  allowNull?: boolean;
  primaryKey?: boolean;
  autoIncrement?: boolean;
}

type RawShowTablesEntry =
  | string
  | {
      tableName?: string;
      TABLE_NAME?: string;
      schema?: string;
      TABLE_SCHEMA?: string;
    };

export class DataClonerValidationError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DataClonerValidationError';
    this.statusCode = statusCode;
  }
}

export function resolveSequelizeDatabase(app: Application, dataSourceKey: string): Database {
  const dataSource = app.dataSourceManager.get(dataSourceKey) as { collectionManager?: { db?: Database } } | undefined;
  if (!dataSource) {
    throw new DataClonerValidationError(`DataSource "${dataSourceKey}" was not found`, 400);
  }
  const db = dataSource.collectionManager?.db;
  if (!db?.sequelize) {
    throw new DataClonerValidationError(`DataSource "${dataSourceKey}" is not a SQL/Sequelize datasource`, 400);
  }
  return db;
}

function normalizeTableEntry(entry: RawShowTablesEntry): string | null {
  if (typeof entry === 'string') {
    return entry === 'sqlite_sequence' ? null : entry;
  }
  const schema = entry.schema ?? entry.TABLE_SCHEMA;
  if (schema && schema !== 'dbo' && schema !== 'public') {
    return null;
  }
  const name = entry.tableName ?? entry.TABLE_NAME ?? null;
  if (!name || name === 'sqlite_sequence') {
    return null;
  }
  return name;
}

export class SchemaValidatorService {
  app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  /**
   * Inspect all user tables and column metadata across MSSQL, PostgreSQL, MySQL, MariaDB, and SQLite.
   */
  async getSchemaMap(db: Database): Promise<Record<string, Record<string, RawTableColumnDescription>>> {
    const queryInterface = db.sequelize.getQueryInterface();
    const rawTables = (await queryInterface.showAllTables()) as RawShowTablesEntry[];
    const tableNames = Array.from(
      new Set(rawTables.map(normalizeTableEntry).filter((name): name is string => Boolean(name))),
    ).sort((a, b) => a.localeCompare(b));

    const schemaMap: Record<string, Record<string, RawTableColumnDescription>> = {};
    for (const tableName of tableNames) {
      const description = (await queryInterface.describeTable(tableName)) as Record<string, RawTableColumnDescription>;
      schemaMap[tableName] = description;
    }
    return schemaMap;
  }

  async countTableRecords(db: Database, tableName: string): Promise<number> {
    const quotedTable = db.sequelize.getQueryInterface().quoteIdentifier(tableName);
    const [rows] = (await db.sequelize.query(`SELECT COUNT(*) AS "total_count" FROM ${quotedTable}`)) as [
      Array<Record<string, unknown>>,
      unknown,
    ];
    const firstRow = rows?.[0];
    if (!firstRow) return 0;
    const rawVal = firstRow.total_count ?? firstRow.TOTAL_COUNT ?? Object.values(firstRow)[0];
    const parsed = Number(rawVal);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  /**
   * Compare schema between two datasources and extract clonable table metadata.
   */
  async validate(
    sourceKey: string,
    targetKey: string,
    selectedTables?: string[],
    sortColumns?: Record<string, string>,
  ): Promise<SchemaValidationResult> {
    if (!sourceKey || !targetKey) {
      throw new DataClonerValidationError('Source and Target datasource are required', 400);
    }
    if (sourceKey === targetKey) {
      throw new DataClonerValidationError('Source and Target datasource must be different', 400);
    }

    const sourceDb = resolveSequelizeDatabase(this.app, sourceKey);
    const targetDb = resolveSequelizeDatabase(this.app, targetKey);

    const sourceMap = await this.getSchemaMap(sourceDb);
    const targetMap = await this.getSchemaMap(targetDb);

    const candidateTables = selectedTables && selectedTables.length > 0 ? selectedTables : Object.keys(sourceMap);

    const errors: string[] = [];
    const validTables: ValidatedTableSpec[] = [];

    if (candidateTables.length === 0) {
      errors.push(`Source datasource "${sourceKey}" contains no tables to clone.`);
    }

    for (const tableName of candidateTables) {
      const sourceCols = sourceMap[tableName];
      if (!sourceCols) {
        errors.push(`Table ${tableName} does not exist in source.`);
        continue;
      }

      const targetCols = targetMap[tableName];
      if (!targetCols) {
        errors.push(`Table ${tableName} does not exist in target.`);
        continue;
      }

      const sourceColNames = Object.keys(sourceCols);
      const targetColSet = new Set(Object.keys(targetCols));
      let missingColumn = false;

      for (const colName of sourceColNames) {
        if (!targetColSet.has(colName)) {
          errors.push(`Column ${colName} in table ${tableName} does not exist in target.`);
          missingColumn = true;
        }
      }

      const requestedSortCol = sortColumns?.[tableName];
      const detectedPkCol = sourceColNames.find((col) => Boolean(sourceCols[col]?.primaryKey));
      const fallbackIdCol = sourceCols.id ? 'id' : sourceColNames[0];
      const sortColumn = requestedSortCol || detectedPkCol || fallbackIdCol;

      if (!sortColumn || !sourceCols[sortColumn]) {
        errors.push(`Sort column "${sortColumn || ''}" does not exist in source table ${tableName}.`);
        continue;
      }
      if (!targetColSet.has(sortColumn)) {
        errors.push(`Sort column "${sortColumn}" in table ${tableName} does not exist in target.`);
        continue;
      }

      if (!missingColumn) {
        validTables.push({
          tableName,
          sortColumn,
          columns: sourceColNames,
        });
      }
    }

    return {
      isValid: errors.length === 0 && validTables.length > 0,
      errors,
      tables: validTables,
    };
  }
}
