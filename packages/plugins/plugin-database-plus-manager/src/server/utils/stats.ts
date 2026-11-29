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
  options?: {
    field?: string;
    primaryKey?: boolean;
    allowNull?: boolean;
    uiSchema?: {
      title?: unknown;
    };
  };
}

interface CollectionInfo {
  name?: string;
  options?: { title?: unknown; origin?: unknown };
  fields?: Map<string, FieldEntryLike>;
  tableName(): string;
  model: {
    primaryKeyAttribute: string;
    getTableName(): string;
    getAttributes?: () => Record<string, RawModelAttribute>;
  };
}

interface RowCountRepository {
  getEstimatedRowCount(): Promise<number>;
  count(): Promise<number>;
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
  getCollection(name: string): unknown;
  getRepository(name: string): unknown;
  queryInterface?: Partial<QueryInterface>;
}

interface CollectionMetaModel {
  get(): { name: string; title?: string; options?: { origin?: unknown } };
}

export interface CollectionsDatabase {
  collections?: Map<string, unknown>;
  getCollection(name: string): unknown;
  getRepository(name: string): unknown;
}

export interface CollectionStats {
  name: string;
  tableName: string;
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
  estimatedRowCount: number | null;
  isSystem: boolean;
  primaryKey: string | null;
  fields: CollectionFieldMeta[];
  columns: CollectionColumnMeta[];
  associationFields: AssociationFieldOption[];
}

const ASSOCIATION_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray']);

export function cleanTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  const match = trimmed.match(/^\{\{\s*t\(\s*['"](.+?)['"](?:\s*,.*)?\)\s*\}\}$/);
  return match ? match[1] : trimmed;
}

export function extractCollectionSchema(db: { getCollection(name: string): unknown }, collectionName: string) {
  const fields: CollectionFieldMeta[] = [];
  const columns: CollectionColumnMeta[] = [];
  const associationFields: AssociationFieldOption[] = [];
  let primaryKey: string | null = null;

  let collection: CollectionInfo | undefined;
  try {
    collection = db.getCollection(collectionName) as CollectionInfo | undefined;
  } catch {
    collection = undefined;
  }
  if (!collection) {
    return { primaryKey, fields, columns, associationFields };
  }

  primaryKey = collection.model?.primaryKeyAttribute ?? null;
  const rawAttributes = typeof collection.model?.getAttributes === 'function' ? collection.model.getAttributes() : {};
  const seenColumns = new Set<string>();

  if (collection.fields instanceof Map) {
    for (const [fieldName, fieldDef] of collection.fields.entries()) {
      const type = String(fieldDef?.type || 'string');
      const isAssociation = ASSOCIATION_TYPES.has(type) || Boolean(fieldDef?.target);
      const attr = rawAttributes[fieldName];
      const columnName = String(attr?.field || fieldDef?.options?.field || fieldName);
      const title = cleanTitle(fieldDef?.options?.uiSchema?.title, fieldName);
      const isPk = Boolean(attr?.primaryKey || fieldDef?.options?.primaryKey || fieldName === primaryKey);
      const allowNull = attr?.allowNull !== undefined ? Boolean(attr.allowNull) : !isPk;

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

      if (!isAssociation && (attr || !fieldDef?.target)) {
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

      if (isAssociation && fieldDef?.target) {
        let targetCol: CollectionInfo | undefined;
        try {
          targetCol = db.getCollection(fieldDef.target) as CollectionInfo | undefined;
        } catch {
          targetCol = undefined;
        }
        if (targetCol?.fields instanceof Map) {
          for (const [subName, subDef] of targetCol.fields.entries()) {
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
  const collection = db.getCollection(collectionName) as CollectionInfo | undefined;
  if (!collection) {
    throw Object.assign(new Error(`Collection "${collectionName}" does not exist`), { status: 400 });
  }
  const repository = db.getRepository(collectionName) as Partial<RowCountRepository> | undefined;
  const tableName = collection.tableName();
  const primaryKey = collection.model?.primaryKeyAttribute ?? null;
  const schema = extractCollectionSchema(db, collectionName);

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
      autoIncrement = await db.queryInterface.getAutoIncrementInfo({
        tableInfo: { tableName },
        fieldName: primaryKey,
      });
    } catch {
      autoIncrement = null;
    }
  }

  return {
    name: collectionName,
    tableName,
    tableExists,
    estimatedRowCount,
    rowCount,
    primaryKey,
    autoIncrement,
    columns: schema.columns,
  };
}

export async function listCollections(
  db: CollectionsDatabase,
  options?: { includeSystem?: boolean },
): Promise<CollectionSummaryItem[]> {
  const includeSystem = Boolean(options?.includeSystem);
  const metaRepository = db.getRepository('collections') as { find?: () => Promise<CollectionMetaModel[]> } | undefined;
  const rows = metaRepository?.find ? await metaRepository.find() : [];

  const result: CollectionSummaryItem[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const meta = row.get();
    const isSystem = Boolean(meta.options && meta.options.origin);
    if (isSystem && !includeSystem) continue;
    const name = meta.name;
    if (!name || name.startsWith('_') || seen.has(name)) continue;
    seen.add(name);

    let tableName = name;
    let estimatedRowCount: number | null = null;
    try {
      const col = db.getCollection(name) as CollectionInfo | undefined;
      if (col) tableName = col.tableName();
      const repo = db.getRepository(name) as Partial<RowCountRepository> | undefined;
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
      estimatedRowCount,
      isSystem,
      primaryKey: schema.primaryKey,
      fields: schema.fields,
      columns: schema.columns,
      associationFields: schema.associationFields,
    });
  }

  if (includeSystem && db.collections instanceof Map) {
    for (const [name, rawCol] of db.collections.entries()) {
      if (!name || name.startsWith('_') || seen.has(name)) continue;
      seen.add(name);
      const col = rawCol as CollectionInfo;
      let tableName = name;
      let estimatedRowCount: number | null = null;
      try {
        tableName = col.tableName();
        const repo = db.getRepository(name) as Partial<RowCountRepository> | undefined;
        if (repo?.getEstimatedRowCount) {
          estimatedRowCount = await repo.getEstimatedRowCount();
        }
      } catch {
        estimatedRowCount = null;
      }
      const schema = extractCollectionSchema(db, name);
      result.push({
        name,
        title: cleanTitle(col.options?.title, name),
        tableName,
        estimatedRowCount,
        isSystem: true,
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
  return db.queryInterface.listViews();
}

export function getTableDefinition(db: StatsDatabase, tableName: string) {
  if (!db.queryInterface?.showTableDefinition) return Promise.resolve(null);
  return db.queryInterface.showTableDefinition({ tableName });
}
