// SPDX-License-Identifier: Apache-2.0

export interface CollectionFieldMeta {
  name: string;
  title: string;
  type: string;
  columnName: string;
  isAssociation: boolean;
  target?: string;
  primaryKey: boolean;
  allowNull: boolean;
}

export interface CollectionColumnMeta {
  name: string;
  fieldName: string;
  title: string;
  type: string;
  primaryKey: boolean;
  allowNull: boolean;
}

export interface AssociationFieldOption {
  value: string;
  label: string;
  type: string;
}

interface RawModelAttribute {
  field?: string;
  primaryKey?: boolean;
  allowNull?: boolean;
  type?: unknown;
}

interface FieldEntryLike {
  name: string;
  type?: string;
  target?: string;
  primaryKey?: boolean;
  options?: {
    field?: string;
    columnName?: string;
    primaryKey?: boolean;
    allowNull?: boolean;
    uiSchema?: {
      title?: unknown;
    };
  };
}

interface CollectionInfo {
  name?: string;
  filterTargetKey?: string | string[];
  options?: {
    title?: unknown;
    origin?: unknown;
    tableName?: string;
    schema?: string;
    filterTargetKey?: string | string[];
    fields?: FieldEntryLike[];
  };
  fields?: Map<string, FieldEntryLike> | FieldEntryLike[];
  tableName?: (() => string) | string;
  repository?: Partial<RowCountRepository>;
  model?: {
    primaryKeyAttribute?: string;
    getTableName?: () => string | { tableName?: string; schema?: string };
    getAttributes?: () => Record<string, RawModelAttribute>;
  };
}

interface RowCountRepository {
  getEstimatedRowCount(): Promise<number>;
  count(options?: Record<string, unknown>): Promise<number>;
}

interface QueryInterface {
  collectionTableExists(collection: unknown): Promise<boolean>;
  listViews(options?: { schema?: string }): Promise<unknown[]>;
  showTableDefinition(tableInfo: { tableName: string; schema?: string }): Promise<unknown>;
  getAutoIncrementInfo(options: {
    tableInfo: { tableName: string; schema?: string };
    fieldName: string;
  }): Promise<{ seqName?: string; currentVal: number }>;
}

export interface StatsDatabase {
  options?: { schema?: string };
  collections?: Map<string, unknown>;
  getCollection?(name: string): unknown;
  getCollections?(): unknown[];
  getRepository?(name: string): unknown;
  queryInterface?: Partial<QueryInterface>;
}

interface CollectionMetaModel {
  get?: (key?: string) => unknown;
  name?: string;
  title?: string;
  options?: { origin?: unknown; title?: unknown };
}

export interface CollectionsDatabase {
  options?: { schema?: string };
  collections?: Map<string, unknown>;
  getCollection?(name: string): unknown;
  getCollections?(): unknown[];
  getRepository?(name: string): unknown;
}

export interface CollectionStats {
  name: string;
  tableName: string;
  schema?: string;
  tableExists: boolean;
  estimatedRowCount: number | null;
  rowCount: number | null;
  primaryKey: string | null;
  autoIncrement: { seqName?: string; currentVal: number } | null;
  columns?: CollectionColumnMeta[];
}

export interface CollectionSummaryItem {
  name: string;
  title: string;
  tableName: string;
  schema?: string;
  estimatedRowCount: number | null;
  isSystem: boolean;
  primaryKey: string | null;
  fields: CollectionFieldMeta[];
  columns: CollectionColumnMeta[];
  associationFields: AssociationFieldOption[];
}

export interface ListCollectionsOptions {
  includeSystem?: boolean;
  dataSourceKey?: string;
  mainDb?: CollectionsDatabase | null;
}

const ASSOCIATION_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray']);

export function cleanTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  const match = trimmed.match(/^\{\{\s*t\(\s*['"](.+?)['"](?:\s*,.*)?\)\s*\}\}$/);
  return match ? match[1] : trimmed;
}

export function resolveCollectionTableInfo(
  collection: CollectionInfo | undefined,
  fallbackName: string,
  defaultSchema?: string,
): { tableName: string; schema?: string } {
  let tableName = fallbackName;
  let schema = collection?.options?.schema || defaultSchema;

  if (collection) {
    if (typeof collection.tableName === 'function') {
      const resolved = collection.tableName();
      if (typeof resolved === 'string' && resolved) {
        tableName = resolved;
      }
    } else if (typeof collection.tableName === 'string' && collection.tableName) {
      tableName = collection.tableName;
    } else if (typeof collection.options?.tableName === 'string' && collection.options.tableName) {
      tableName = collection.options.tableName;
    } else if (typeof collection.model?.getTableName === 'function') {
      const modelTable = collection.model.getTableName();
      if (typeof modelTable === 'string' && modelTable) {
        tableName = modelTable;
      } else if (modelTable && typeof modelTable === 'object') {
        if (typeof modelTable.tableName === 'string' && modelTable.tableName) {
          tableName = modelTable.tableName;
        }
        if (typeof modelTable.schema === 'string' && modelTable.schema) {
          schema = modelTable.schema;
        }
      }
    }
  }

  return schema ? { tableName, schema } : { tableName };
}

function iterateCollectionFields(collection: CollectionInfo): Array<[string, FieldEntryLike]> {
  if (collection.fields instanceof Map) {
    return [...collection.fields.entries()];
  }
  const arraySource = Array.isArray(collection.fields)
    ? collection.fields
    : Array.isArray(collection.options?.fields)
      ? collection.options.fields
      : [];
  const entries: Array<[string, FieldEntryLike]> = [];
  for (const item of arraySource) {
    if (item && typeof item.name === 'string' && item.name) {
      entries.push([item.name, item]);
    }
  }
  return entries;
}

function resolvePrimaryKey(collection: CollectionInfo, fieldEntries: Array<[string, FieldEntryLike]>): string | null {
  if (collection.model?.primaryKeyAttribute) {
    return collection.model.primaryKeyAttribute;
  }
  const ftk = collection.filterTargetKey ?? collection.options?.filterTargetKey;
  if (typeof ftk === 'string' && ftk) {
    return ftk;
  }
  for (const [fieldName, fieldDef] of fieldEntries) {
    if (fieldDef?.primaryKey || fieldDef?.options?.primaryKey) {
      return fieldName;
    }
  }
  return null;
}

export function extractCollectionSchema(db: { getCollection?(name: string): unknown }, collectionName: string) {
  const fields: CollectionFieldMeta[] = [];
  const columns: CollectionColumnMeta[] = [];
  const associationFields: AssociationFieldOption[] = [];
  let primaryKey: string | null = null;

  let collection: CollectionInfo | undefined;
  try {
    collection =
      typeof db.getCollection === 'function'
        ? (db.getCollection(collectionName) as CollectionInfo | undefined)
        : undefined;
  } catch {
    collection = undefined;
  }
  if (!collection) {
    return { primaryKey, fields, columns, associationFields };
  }

  const fieldEntries = iterateCollectionFields(collection);
  primaryKey = resolvePrimaryKey(collection, fieldEntries);
  const rawAttributes = typeof collection.model?.getAttributes === 'function' ? collection.model.getAttributes() : {};
  const hasModel = Boolean(collection.model);
  const seenColumns = new Set<string>();

  for (const [fieldName, fieldDef] of fieldEntries) {
    const type = String(fieldDef?.type || 'string');
    const isAssociation = ASSOCIATION_TYPES.has(type) || Boolean(fieldDef?.target);
    const attr = rawAttributes[fieldName];
    const columnName = String(attr?.field || fieldDef?.options?.field || fieldDef?.options?.columnName || fieldName);
    const title = cleanTitle(fieldDef?.options?.uiSchema?.title, fieldName);
    const isPk = Boolean(
      attr?.primaryKey || fieldDef?.primaryKey || fieldDef?.options?.primaryKey || fieldName === primaryKey,
    );
    const allowNull =
      attr?.allowNull !== undefined
        ? Boolean(attr.allowNull)
        : fieldDef?.options?.allowNull !== undefined
          ? Boolean(fieldDef.options.allowNull)
          : !isPk;

    fields.push({
      name: fieldName,
      title,
      type,
      columnName,
      isAssociation,
      ...(fieldDef?.target ? { target: fieldDef.target } : {}),
      primaryKey: isPk,
      allowNull,
    });

    if (!isAssociation && (attr || !fieldDef?.target || !hasModel)) {
      seenColumns.add(columnName);
      columns.push({
        name: columnName,
        fieldName,
        title,
        type,
        primaryKey: isPk,
        allowNull,
      });
    }

    if (isAssociation && fieldDef?.target && typeof db.getCollection === 'function') {
      let targetCol: CollectionInfo | undefined;
      try {
        targetCol = db.getCollection(fieldDef.target) as CollectionInfo | undefined;
      } catch {
        targetCol = undefined;
      }
      if (targetCol) {
        for (const [subName, subDef] of iterateCollectionFields(targetCol)) {
          const subType = String(subDef?.type || 'string');
          if (ASSOCIATION_TYPES.has(subType) || subDef?.target) continue;
          const subTitle = cleanTitle(subDef?.options?.uiSchema?.title, subName);
          associationFields.push({
            value: `${fieldName}.${subName}`,
            label: `${title} → ${subTitle} (${fieldName}.${subName})`,
            type: subType,
          });
        }
      }
    }
  }

  for (const [attrName, attrDef] of Object.entries(rawAttributes)) {
    const colName = String(attrDef?.field || attrName);
    if (seenColumns.has(colName)) continue;
    seenColumns.add(colName);
    const isPk = Boolean(attrDef?.primaryKey || attrName === primaryKey);
    const allowNull = attrDef?.allowNull !== undefined ? Boolean(attrDef.allowNull) : !isPk;
    const rawType = attrDef?.type ? String(attrDef.type) : 'column';
    columns.push({
      name: colName,
      fieldName: attrName,
      title: attrName,
      type: rawType,
      primaryKey: isPk,
      allowNull,
    });
    if (!fields.some((f) => f.name === attrName)) {
      fields.push({
        name: attrName,
        title: attrName,
        type: rawType.toLowerCase(),
        columnName: colName,
        isAssociation: false,
        primaryKey: isPk,
        allowNull,
      });
    }
  }

  return { primaryKey, fields, columns, associationFields };
}

export async function getStats(
  db: StatsDatabase,
  collectionName: string,
  options?: { exact?: boolean },
): Promise<CollectionStats> {
  const collection =
    typeof db.getCollection === 'function'
      ? (db.getCollection(collectionName) as CollectionInfo | undefined)
      : undefined;
  if (!collection) {
    throw Object.assign(new Error(`Collection "${collectionName}" does not exist`), { status: 400 });
  }
  const repository = (
    typeof db.getRepository === 'function' ? db.getRepository(collectionName) : collection.repository
  ) as Partial<RowCountRepository> | undefined;
  const { tableName, schema: tableSchema } = resolveCollectionTableInfo(collection, collectionName, db.options?.schema);
  const schemaMeta = extractCollectionSchema(db, collectionName);
  const primaryKey = schemaMeta.primaryKey;

  let tableExists = false;
  let estimatedRowCount: number | null = null;
  let rowCount: number | null = null;
  let autoIncrement: { seqName?: string; currentVal: number } | null = null;

  try {
    tableExists = db.queryInterface?.collectionTableExists
      ? await db.queryInterface.collectionTableExists(collection)
      : true;
  } catch {
    tableExists = true;
  }

  try {
    estimatedRowCount = repository?.getEstimatedRowCount ? await repository.getEstimatedRowCount() : null;
  } catch {
    estimatedRowCount = null;
  }

  if (options?.exact !== false) {
    try {
      rowCount = repository?.count ? await repository.count() : null;
    } catch {
      rowCount = null;
    }
  }

  if (primaryKey && tableExists && db.queryInterface?.getAutoIncrementInfo) {
    try {
      const tableInfo = tableSchema ? { tableName, schema: tableSchema } : { tableName };
      autoIncrement = await db.queryInterface.getAutoIncrementInfo({
        tableInfo,
        fieldName: primaryKey,
      });
    } catch {
      autoIncrement = null;
    }
  }

  return {
    name: collectionName,
    tableName,
    ...(tableSchema ? { schema: tableSchema } : {}),
    tableExists,
    estimatedRowCount,
    rowCount,
    primaryKey,
    autoIncrement,
    columns: schemaMeta.columns,
  };
}

function readMetaObject(
  row: CollectionMetaModel,
): { name: string; title?: unknown; options?: { origin?: unknown } } | null {
  if (typeof row.get === 'function') {
    const raw = row.get();
    if (raw && typeof raw === 'object') {
      const rec = raw as Record<string, unknown>;
      if (typeof rec.name === 'string') {
        return {
          name: rec.name,
          title: rec.title,
          options: rec.options as { origin?: unknown } | undefined,
        };
      }
    }
  }
  if (typeof row.name === 'string') {
    return {
      name: row.name,
      title: row.title ?? row.options?.title,
      options: row.options,
    };
  }
  return null;
}

async function readExternalMetadataTitles(
  mainDb: CollectionsDatabase | null | undefined,
  dataSourceKey: string | undefined,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (!mainDb || !dataSourceKey || dataSourceKey === 'main' || typeof mainDb.getRepository !== 'function') {
    return titles;
  }
  try {
    const repo = mainDb.getRepository('dataSourcesCollections') as
      | { find?: (opts: { filter: Record<string, unknown> }) => Promise<CollectionMetaModel[]> }
      | undefined;
    if (!repo?.find) return titles;
    const rows = await repo.find({ filter: { dataSourceKey } });
    for (const row of rows) {
      const meta = readMetaObject(row);
      if (meta?.name && meta.title) {
        titles.set(meta.name, cleanTitle(meta.title, meta.name));
      }
    }
  } catch {
    // Ignore when external metadata collection is absent
  }
  return titles;
}

function collectRuntimeCollections(db: CollectionsDatabase): Array<[string, CollectionInfo]> {
  if (db.collections instanceof Map) {
    return [...db.collections.entries()].map(([name, col]) => [name, col as CollectionInfo]);
  }
  if (typeof db.getCollections === 'function') {
    const list = db.getCollections();
    const out: Array<[string, CollectionInfo]> = [];
    for (const item of list) {
      const col = item as CollectionInfo;
      if (col && typeof col.name === 'string' && col.name) {
        out.push([col.name, col]);
      }
    }
    return out;
  }
  return [];
}

export async function listCollections(
  db: CollectionsDatabase,
  options?: ListCollectionsOptions,
): Promise<CollectionSummaryItem[]> {
  const includeSystem = Boolean(options?.includeSystem);
  const isExternal = Boolean(options?.dataSourceKey && options.dataSourceKey !== 'main');

  let rows: CollectionMetaModel[] = [];
  let hasMetaCatalog = false;
  if (!isExternal && typeof db.getRepository === 'function') {
    try {
      const metaRepository = db.getRepository('collections') as
        | { find?: () => Promise<CollectionMetaModel[]> }
        | undefined;
      if (metaRepository?.find) {
        rows = await metaRepository.find();
        hasMetaCatalog = true;
      }
    } catch {
      rows = [];
      hasMetaCatalog = false;
    }
  }

  const externalTitles = isExternal
    ? await readExternalMetadataTitles(options?.mainDb, options?.dataSourceKey)
    : new Map<string, string>();
  const result: CollectionSummaryItem[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const meta = readMetaObject(row);
    if (!meta) continue;
    const isSystem = Boolean(meta.options && meta.options.origin);
    if (isSystem && !includeSystem) continue;
    const name = meta.name;
    if (!name || name.startsWith('_') || seen.has(name)) continue;
    seen.add(name);

    let tableName = name;
    let tableSchema: string | undefined;
    let estimatedRowCount: number | null = null;
    try {
      const col =
        typeof db.getCollection === 'function' ? (db.getCollection(name) as CollectionInfo | undefined) : undefined;
      if (col) {
        const resolved = resolveCollectionTableInfo(col, name, db.options?.schema);
        tableName = resolved.tableName;
        tableSchema = resolved.schema;
      }
      const repo = (typeof db.getRepository === 'function' ? db.getRepository(name) : undefined) as
        | Partial<RowCountRepository>
        | undefined;
      if (repo?.getEstimatedRowCount) {
        estimatedRowCount = await repo.getEstimatedRowCount();
      }
    } catch {
      estimatedRowCount = null;
    }

    const schema = extractCollectionSchema(db, name);
    result.push({
      name,
      title: cleanTitle(meta.title, name),
      tableName,
      ...(tableSchema ? { schema: tableSchema } : {}),
      estimatedRowCount,
      isSystem,
      primaryKey: schema.primaryKey,
      fields: schema.fields,
      columns: schema.columns,
      associationFields: schema.associationFields,
    });
  }

  // External data sources (SQL or Non-SQL) do not carry NocoBase's main `collections` table, so always enumerate their
  // loaded runtime collections. On `main` (when `hasMetaCatalog` is true), runtime-only collections are system tables.
  const shouldScanRuntime = isExternal || !hasMetaCatalog || includeSystem;
  if (shouldScanRuntime) {
    for (const [name, col] of collectRuntimeCollections(db)) {
      if (!name || name.startsWith('_') || seen.has(name)) continue;
      const isSystem = hasMetaCatalog ? true : Boolean(col.options?.origin);
      if (isSystem && !includeSystem) continue;
      seen.add(name);

      let tableName = name;
      let tableSchema: string | undefined;
      let estimatedRowCount: number | null = null;
      try {
        const resolved = resolveCollectionTableInfo(col, name, db.options?.schema);
        tableName = resolved.tableName;
        tableSchema = resolved.schema;
        const repo = (typeof db.getRepository === 'function' ? db.getRepository(name) : col.repository) as
          | Partial<RowCountRepository>
          | undefined;
        if (repo?.getEstimatedRowCount) {
          estimatedRowCount = await repo.getEstimatedRowCount();
        }
      } catch {
        estimatedRowCount = null;
      }
      const schema = extractCollectionSchema(db, name);
      const fallbackTitle = externalTitles.get(name) || cleanTitle(col.options?.title, name);
      result.push({
        name,
        title: fallbackTitle,
        tableName,
        ...(tableSchema ? { schema: tableSchema } : {}),
        estimatedRowCount,
        isSystem,
        primaryKey: schema.primaryKey,
        fields: schema.fields,
        columns: schema.columns,
        associationFields: schema.associationFields,
      });
    }
  }

  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

export function getViews(db: StatsDatabase) {
  if (!db.queryInterface?.listViews) return Promise.resolve([]);
  const schema = db.options?.schema;
  return schema ? db.queryInterface.listViews({ schema }) : db.queryInterface.listViews();
}

export function getTableDefinition(db: StatsDatabase, tableName: string, schema?: string) {
  if (!db.queryInterface?.showTableDefinition) return Promise.resolve(null);
  const resolvedSchema = schema || db.options?.schema;
  return db.queryInterface.showTableDefinition(resolvedSchema ? { tableName, schema: resolvedSchema } : { tableName });
}
