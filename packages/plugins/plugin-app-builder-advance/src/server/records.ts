/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import { list, object } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { andFilters, conditions, fault, filterFor, hash, identifier, rowInput } from './contracts';
import type { RowInput, PlanSpec, Selection, RecordNode } from './contracts';
import { native, fieldsAllowed } from './native';
import type { Principal } from './native';

const privateTypes = new Set(['password', 'encryption', 'token', 'context']);
const complexTypes = new Set([
  'attachment',
  'virtual',
  'formula',
  'sequence',
  'hasMany',
  'belongsToMany',
  'belongsTo',
  'hasOne',
  'array',
  'json',
  'jsonb',
]);
const numericTypes = new Set(['integer', 'bigInt', 'float', 'double', 'real', 'decimal']);
const instantTypes = new Set(['date', 'datetime', 'datetimeTz', 'datetimeNoTz']);
const plainDecimal = /^-?\d+(?:\.\d+)?$/;
const canonicalDecimal = (text: string) =>
  text
    .replace(/^(-?)0+(?=\d)/, '$1')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
const numberOf = (v: unknown) =>
  typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN;
// Postgres returns DECIMAL as text and datetimes as UTC ISO strings, so compare by field type rather than JSON shape.
export function sameValue(type: unknown, a: unknown, b: unknown) {
  if (hash(a) === hash(b)) return true;
  if (a == null || b == null || typeof a === 'boolean' || typeof b === 'boolean') return false;
  const t = String(type);
  if (t === 'bigInt') {
    try {
      return BigInt(String(a)) === BigInt(String(b));
    } catch {
      return false;
    }
  }
  if (numericTypes.has(t)) {
    const [x, y] = [String(a).trim(), String(b).trim()];
    if (plainDecimal.test(x) && plainDecimal.test(y)) return canonicalDecimal(x) === canonicalDecimal(y);
    return Number.isFinite(numberOf(a)) && numberOf(a) === numberOf(b);
  }
  if (instantTypes.has(t) && typeof a === 'string' && typeof b === 'string') {
    const [x, y] = [Date.parse(a), Date.parse(b)];
    return Number.isFinite(x) && x === y;
  }
  return false;
}
const typeOf = (fields: Dict[], name: string) => fields.find((f) => f.name === name)?.type;
export function collectionInfo(app: Application, dataSource: string, name: string) {
  identifier.parse(dataSource);
  identifier.parse(name);
  const ds = app.dataSourceManager.get(dataSource);
  const collection = ds?.collectionManager.getCollection(name);
  if (!collection) fault('Collection unavailable', 404);
  const options = object(collection.options);
  if (dataSource === 'main' && options.loadedFromCollectionManager !== true) fault('Business collections only', 403);
  const raw = collection.getFields();
  const fields = (raw instanceof Map ? [...raw.values()] : Array.isArray(raw) ? raw : Object.values(raw ?? {})).map(
    (f) => object(object(f).options ?? f),
  );
  const visible = fields.filter(
    (f) => !privateTypes.has(String(f.type)) && !['password', 'encryption'].includes(String(f.interface)) && !f.hidden,
  );
  const pk = collection.filterTargetKey ?? fields.find((f) => f.primaryKey)?.name;
  const key = typeof pk === 'string' ? pk : Array.isArray(pk) && pk.length === 1 ? pk[0] : undefined;
  if (key && !fields.some((f) => f.name === key) && collection.model?.rawAttributes?.[key]?.primaryKey)
    visible.push({ name: key, primaryKey: true });
  return {
    ds,
    title: String(options.title ?? name),
    fields: visible,
    key,
    readonly: options.writable === false || options.readOnly === true,
  };
}
export async function allowedFields(
  app: Application,
  ctx: Context,
  source: string,
  name: string,
  action: 'get' | 'list' | 'update',
) {
  const info = collectionInfo(app, source, name);
  const collection = info.ds.collectionManager.getCollection(name);
  if (
    collection.unavailableActions?.().includes(action) ||
    (collection.availableActions && !collection.availableActions().includes(action))
  )
    fault('Native action denied', 403);
  if (action === 'update' && info.readonly) fault('Collection is read only', 403);
  const checking = ctx.action.clone();
  checking.actionName = action;
  checking.resourceName = name;
  checking.sourceId = undefined;
  checking.params = {};
  const sourceContext = Object.create(ctx, {
    dataSource: { value: info.ds },
    database: { value: object(info.ds.collectionManager).db },
    action: { value: checking },
    getCurrentRepository: { value: () => info.ds.collectionManager.getRepository(name) },
  });
  await info.ds.acl.getActionParams(sourceContext);
  const params = checking.params;
  return info.fields
    .filter((f) => {
      if (action === 'update' && complexTypes.has(String(f.type))) return false;
      if (
        action === 'update' &&
        (f.primaryKey ||
          f.name === info.key ||
          ['id', 'createdAt', 'updatedAt', 'createdById', 'updatedById'].includes(String(f.name)) ||
          f.readOnly)
      )
        return false;
      try {
        fieldsAllowed(params, [String(f.name)], action);
        return true;
      } catch {
        return false;
      }
    })
    .map((f) => {
      const ui = object(f.uiSchema);
      const rawEnum = Array.isArray(ui.enum) ? list(ui.enum) : [];
      const enumOptions = rawEnum
        .filter((opt) => opt.value !== undefined)
        .slice(0, 30)
        .map((opt) => ({ value: opt.value, label: String(opt.label ?? opt.value) }));
      return {
        name: String(f.name),
        title: ui.title ?? f.title ?? f.name,
        type: f.type,
        ...(typeof f.interface === 'string' && f.interface ? { interface: f.interface } : {}),
        ...(typeof f.target === 'string' && f.target ? { target: f.target } : {}),
        ...(enumOptions.length ? { enum: enumOptions } : {}),
      };
    });
}

export async function accessibleCollections(app: Application, ctx: Context) {
  const manager = app.dataSourceManager as unknown as {
    dataSources?: Map<string, { options?: Dict; collectionManager?: { getCollections?: () => unknown[] } }>;
    get: (key: string) => { options?: Dict; collectionManager?: { getCollections?: () => unknown[] } } | undefined;
  };
  const keys = new Set<string>(['main', ...(manager.dataSources instanceof Map ? manager.dataSources.keys() : [])]);
  const items: {
    dataSource: string;
    collection: string;
    title: string;
    fieldCount: number;
    fields?: { name: string; title: unknown; type: unknown; interface?: string }[];
  }[] = [];
  for (const dsKey of keys) {
    if (!identifier.safeParse(dsKey).success) continue;
    const ds = manager.get(dsKey);
    if (!ds || object(ds.options).enabled === false) continue;
    const rawCols = ds.collectionManager?.getCollections?.() ?? [];
    for (const col of Array.isArray(rawCols) ? rawCols : []) {
      const colObj = object(col);
      const name = String(colObj.name ?? '');
      const opts = object(colObj.options);
      if (!identifier.safeParse(name).success || opts.hidden === true) continue;
      if (dsKey === 'main' && opts.loadedFromCollectionManager !== true) continue;
      try {
        const fields = await allowedFields(app, ctx, dsKey, name, 'list');
        if (fields.length > 0) {
          items.push({
            dataSource: dsKey,
            collection: name,
            title: String(opts.title ?? name),
            fieldCount: fields.length,
            ...(items.length < 30
              ? {
                  fields: fields.slice(0, 25).map((f) => ({
                    name: f.name,
                    title: f.title,
                    type: f.type,
                    ...(f.interface ? { interface: f.interface } : {}),
                  })),
                }
              : {}),
          });
        }
      } catch {
        continue;
      }
      if (items.length >= 200) return items;
    }
  }
  return items.sort((a, b) =>
    a.dataSource === b.dataSource ? a.collection.localeCompare(b.collection) : a.dataSource.localeCompare(b.dataSource),
  );
}

export async function inspectCollection(app: Application, ctx: Context, dataSource: string, name: string) {
  const info = collectionInfo(app, dataSource, name);
  const fields = await allowedFields(app, ctx, dataSource, name, 'list');
  return {
    dataSource,
    collection: name,
    title: info.title,
    ...(info.key ? { primaryKey: info.key } : {}),
    readonly: info.readonly,
    fields,
  };
}
export async function requireFields(
  app: Application,
  ctx: Context,
  source: string,
  name: string,
  action: 'get' | 'list' | 'update',
  fields: string[],
) {
  const allowed = new Set((await allowedFields(app, ctx, source, name, action)).map((f) => f.name));
  if (fields.some((f) => !allowed.has(f))) fault('Field access denied', 403);
}
const allowedComparisons = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$includes', '$in']);
export function checkFilter(value: Dict, fields: Set<string>, depth = 0): Dict {
  if (depth > 8 || Object.keys(value).length > 60) fault('Unsupported table filter');
  for (const [key, condition] of Object.entries(value)) {
    if (key === '$and' || key === '$or') {
      if (!Array.isArray(condition) || condition.length > 80) fault('Unsupported table filter');
      for (const child of condition) {
        if (child === null || typeof child !== 'object' || Array.isArray(child)) fault('Unsupported table filter');
        checkFilter(object(child), fields, depth + 1);
      }
    } else {
      if (!fields.has(key) || !Object.keys(object(condition)).length) fault('Unsupported table filter');
      for (const [operator, item] of Object.entries(object(condition))) {
        if (!allowedComparisons.has(operator) || (operator === '$in') !== Array.isArray(item))
          fault('Unsupported table filter');
        conditions.parse([{ field: key, operator, value: item }]);
      }
    }
  }
  return value;
}
const maxRows = 100;
export async function planRecords(
  app: Application,
  ctx: Context,
  user: Principal,
  input: RowInput,
  selection?: Selection,
  tableFilter?: Dict,
): Promise<PlanSpec> {
  const data = rowInput.parse(input);
  const { collection, dataSource, values } = data;
  const { key } = collectionInfo(app, dataSource, collection);
  if (!key) fault('Single record key required');
  if (data.key == null && !data.where?.length && !(data.useTableFilter && Object.keys(tableFilter ?? {}).length))
    fault('Choose records or a bounded filter');
  if (data.useTableFilter && !tableFilter) fault('Table filter unavailable');
  const fields = Object.keys(values);
  const changed = [...new Set([key, ...fields])];
  const filterNames = data.where?.map((c) => c.field) ?? [];
  await requireFields(app, ctx, dataSource, collection, 'update', fields);
  const readable = await allowedFields(app, ctx, dataSource, collection, 'list');
  const names = new Set(readable.map((f) => f.name));
  if ([...changed, ...filterNames].some((f) => !names.has(f))) fault('Field access denied', 403);
  const filter = checkFilter(
    andFilters(
      data.key != null ? { [key]: { $eq: data.key } } : {},
      filterFor(data.where),
      data.useTableFilter ? tableFilter : undefined,
    ),
    names,
  );
  const raw = await native(app, user, {
    resource: collection,
    action: 'list',
    source: dataSource,
    query: { filter, fields: changed, pageSize: maxRows + 1, sort: [key] },
    fields: changed,
  });
  if (!Array.isArray(raw) || raw.length > maxRows) fault('Narrow the record filter');
  const rows = list(raw).map((row) => {
    if (changed.some((f) => !Object.hasOwn(row, f))) fault('Field access denied', 403);
    return { key: row[key], before: Object.fromEntries(fields.map((f) => [f, row[f]])) };
  });
  const preview = { dataSource, collection, keyField: key, filter, values, rows, count: rows.length };
  return {
    ops: [data.key == null ? 'records.many' : 'records.one'],
    domain: 'records',
    input: data,
    selection,
    before: hash(preview),
    preview,
    lock: 'records/' + dataSource + '/' + collection,
  };
}
export async function applyRecord(app: Application, ctx: Context, user: Principal, spec: PlanSpec, index: number) {
  const input = rowInput.parse(spec.input);
  const { collection, dataSource, values } = input;
  const { key: pk, fields: columns } = collectionInfo(app, dataSource, collection);
  if (pk !== spec.preview.keyField || !pk) fault('Record key changed', 409);
  const row = list(spec.preview.rows)[index];
  const fields = Object.keys(values);
  const written = (record: Dict) =>
    fields.every((f) => Object.hasOwn(record, f) && sameValue(typeOf(columns, f), record[f], values[f]));
  await requireFields(app, ctx, dataSource, collection, 'update', fields);
  const target = andFilters(object(spec.preview.filter), { [pk]: { $eq: row.key } });
  const query = { fields: [pk, ...fields], filter: target, pageSize: 1 };
  const read = async () =>
    list(
      await native(app, user, {
        resource: collection,
        source: dataSource,
        action: 'list',
        query,
        fields: query.fields,
      }),
    )[0];
  const live = await read();
  if (!live) {
    const candidate = list(
      await native(app, user, {
        resource: collection,
        source: dataSource,
        action: 'list',
        query: { ...query, filter: { [pk]: { $eq: row.key } } },
        fields: query.fields,
      }),
    )[0];
    if (candidate && written(candidate)) return { key: row.key, state: 'unchanged' };
    fault('Record unavailable or changed', 409);
  }
  if (written(live)) return { key: row.key, state: 'unchanged' };
  if (fields.some((f) => !Object.hasOwn(live, f) || hash(live[f]) !== hash(object(row.before)[f])))
    fault('Record unavailable or changed', 409);
  const before = Object.fromEntries(fields.map((f) => [f, { $eq: live[f] }]));
  const saved = await native(app, user, {
    resource: collection,
    source: dataSource,
    action: 'update',
    post: true,
    query: { filter: andFilters(target, before) },
    body: values,
    fields,
  });
  // A changed record can legitimately leave the original filter after the update.
  const after = list(
    await native(app, user, {
      resource: collection,
      source: dataSource,
      action: 'list',
      query: { ...query, filter: { [pk]: { $eq: row.key } } },
      fields: query.fields,
    }),
  )[0];
  if ((Array.isArray(saved) && !saved.length) || !after || !written(after)) fault('Record write unverified', 409);
  return { key: row.key, state: 'updated' };
}
export async function workflowRecord(
  app: Application,
  user: Principal,
  node: RecordNode,
  event: Dict,
  ruleFilter: Dict = {},
) {
  const info = collectionInfo(app, node.dataSource, node.collection);
  const key = node.key ?? event[node.eventKeyField];
  if (!info.key || (typeof key !== 'number' && typeof key !== 'string')) fault('Single record key required');
  const fields = node.action === 'get' ? node.fields : Object.keys(node.values);
  const allowed = info.fields.filter((f) => !complexTypes.has(String(f.type))).map((f) => String(f.name));
  if (
    fields.some((f) => !allowed.includes(f)) ||
    (node.action === 'update' &&
      (info.readonly ||
        fields.includes(info.key) ||
        fields.some((f) => ['createdAt', 'updatedAt', 'createdById', 'updatedById'].includes(f))))
  )
    fault('Field access denied', 403);
  const filter = andFilters({ [info.key]: { $eq: key } }, ruleFilter);
  const filterFields = Object.keys(object(ruleFilter)).length
    ? list(ruleFilter.$and).flatMap((part) => Object.keys(part))
    : [];
  const readFields = [...new Set([info.key, ...fields, ...filterFields])];
  const read = async () =>
    list(
      await native(app, user, {
        resource: node.collection,
        source: node.dataSource,
        action: 'list',
        query: { filter, fields: readFields, pageSize: 1 },
        fields: readFields,
      }),
    )[0];
  const before = await read();
  if (!before || fields.some((f) => !Object.hasOwn(before, f))) fault('Record unavailable or changed', 403);
  if (node.action === 'update') {
    const same = (record: Dict, f: string) => sameValue(typeOf(info.fields, f), record[f], node.values[f]);
    if (fields.every((f) => same(before, f))) return { updated: 0 };
    const saved = await native(app, user, {
      resource: node.collection,
      source: node.dataSource,
      action: 'update',
      post: true,
      query: { filter: andFilters(filter, Object.fromEntries(fields.map((f) => [f, { $eq: before[f] }]))) },
      body: node.values,
      fields,
    });
    if (!Array.isArray(saved) || saved.length !== 1 || fields.some((f) => !same(object(saved[0]), f)))
      fault('Record write unverified', 409);
    return { updated: 1 };
  }
  return Object.fromEntries(fields.map((f) => [f, before[f]]));
}
