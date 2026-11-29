// SPDX-License-Identifier: Apache-2.0

export type IndexAttribute = string | { attribute: string; order?: 'ASC' | 'DESC'; length?: number };

export interface AddIndexOptions {
  name: string;
  fields: IndexAttribute[];
  unique?: boolean;
}

export interface ListedIndex {
  name?: string;
  primary?: boolean;
  unique?: boolean;
  fields?: unknown[];
  [key: string]: unknown;
}

interface IndexQueryInterface {
  showIndex: (tableName: string) => Promise<ListedIndex[]>;
  addIndex: (
    tableName: string,
    attributes: IndexAttribute[],
    options: { name: string; unique?: boolean },
  ) => Promise<unknown>;
  removeIndex: (tableName: string, indexName: string) => Promise<unknown>;
}

export type IndexDatabase = {
  sequelize: { getQueryInterface(): unknown };
  collections?: Map<string, unknown>;
  getCollection?: (name: string) => unknown;
};

function getQueryInterface(db: IndexDatabase): IndexQueryInterface {
  return db.sequelize.getQueryInterface() as IndexQueryInterface;
}

export function listIndexes(db: IndexDatabase, tableName: string) {
  return getQueryInterface(db).showIndex(tableName);
}

export function addIndex(db: IndexDatabase, tableName: string, options: AddIndexOptions) {
  const indexOptions = options.unique ? { name: options.name, unique: true } : { name: options.name };
  return getQueryInterface(db).addIndex(tableName, options.fields, indexOptions);
}

export function removeIndex(db: IndexDatabase, tableName: string, indexName: string) {
  return getQueryInterface(db).removeIndex(tableName, indexName);
}
