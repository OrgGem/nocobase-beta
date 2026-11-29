// SPDX-License-Identifier: Apache-2.0

import { resolveDatabase, type DatabaseLike } from '../utils/datasource';
import {
  type IndexAttribute,
  addIndex as createIndex,
  listIndexes as fetchIndexes,
  removeIndex as dropIndex,
} from '../utils/indexes';
import { readParam } from '../utils/params';

interface CollectionWithTable {
  tableName?: () => string;
}

function throwBadRequest(ctx: { throw?: (status: number, message?: string) => never }, message: string): never {
  if (typeof ctx.throw === 'function') {
    ctx.throw(400, message);
  }
  throw Object.assign(new Error(message), { status: 400 });
}

function resolveTableName(
  ctx: { throw?: (status: number, message?: string) => never },
  db: DatabaseLike,
  rawTableOrCollection: string | undefined,
): string {
  const target = rawTableOrCollection?.trim();
  if (!target) {
    throwBadRequest(ctx, 'A table name is required');
  }

  if (typeof db.getCollection === 'function') {
    const byCollection = db.getCollection(target) as CollectionWithTable | undefined;
    if (byCollection && typeof byCollection.tableName === 'function') {
      return byCollection.tableName();
    }
  }

  if (db.collections instanceof Map) {
    for (const item of db.collections.values()) {
      const col = item as CollectionWithTable;
      if (typeof col?.tableName === 'function' && col.tableName() === target) {
        return target;
      }
    }
    throwBadRequest(ctx, `Table "${target}" does not belong to any registered collection`);
  }

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(target)) {
    throwBadRequest(ctx, 'Invalid table name');
  }
  return target;
}

export function normalizeIndexFields(input: unknown): IndexAttribute[] {
  const list = Array.isArray(input) ? input : [input];
  const normalized: IndexAttribute[] = [];

  for (const raw of list) {
    if (!raw) continue;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) normalized.push(trimmed);
      continue;
    }
    if (typeof raw === 'object') {
      const record = raw as Record<string, unknown>;
      const attribute = String(record.attribute ?? record.field ?? record.name ?? '').trim();
      if (!attribute) continue;
      const orderRaw = typeof record.order === 'string' ? record.order.toUpperCase() : undefined;
      const order = orderRaw === 'ASC' || orderRaw === 'DESC' ? orderRaw : undefined;
      const lengthNum = record.length !== undefined && record.length !== null ? Number(record.length) : undefined;
      const length = lengthNum && Number.isSafeInteger(lengthNum) && lengthNum > 0 ? lengthNum : undefined;
      if (!order && !length) {
        normalized.push(attribute);
      } else {
        normalized.push({
          attribute,
          ...(order ? { order } : {}),
          ...(length ? { length } : {}),
        });
      }
    }
  }

  return normalized;
}

export async function listIndexes(ctx, next) {
  const { db } = resolveDatabase(ctx);
  const requested = readParam<string>(ctx, 'tableName') || readParam<string>(ctx, 'collection');
  const tableName = resolveTableName(ctx, db, requested);
  const indexes = await fetchIndexes(db, tableName);
  ctx.body = { indexes, tableName };
  await next();
}

export async function addIndex(ctx, next) {
  const { db } = resolveDatabase(ctx);
  const requested = readParam<string>(ctx, 'tableName') || readParam<string>(ctx, 'collection');
  const tableName = resolveTableName(ctx, db, requested);
  const name = readParam<string>(ctx, 'name')?.trim();
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throwBadRequest(ctx, 'A valid index name is required');
  }

  const fields = normalizeIndexFields(readParam<unknown>(ctx, 'fields', []));
  if (!fields.length) {
    throwBadRequest(ctx, 'At least one column is required');
  }

  const unique = Boolean(readParam<unknown>(ctx, 'unique', false));
  await createIndex(db, tableName, { name, fields, unique });

  ctx.body = { ok: true };
  await next();
}

export async function removeIndex(ctx, next) {
  const { db } = resolveDatabase(ctx);
  const requested = readParam<string>(ctx, 'tableName') || readParam<string>(ctx, 'collection');
  const tableName = resolveTableName(ctx, db, requested);
  const indexName = (readParam<string>(ctx, 'indexName') || readParam<string>(ctx, 'name'))?.trim();
  if (!indexName) {
    throwBadRequest(ctx, 'An index name is required');
  }

  const existing = await fetchIndexes(db, tableName);
  const matched = Array.isArray(existing) ? existing.find((item) => item?.name === indexName) : undefined;
  if (matched?.primary) {
    throwBadRequest(ctx, 'Cannot remove a primary key index');
  }

  await dropIndex(db, tableName, indexName);

  ctx.body = { ok: true };
  await next();
}
