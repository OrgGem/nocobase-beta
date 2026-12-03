/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Context, Next } from '@nocobase/actions';
import { COLLECTION } from '../../shared/constants';
import {
  NormalizedOcrItem,
  OcrColumnMapping,
  OcrMappingProfile,
  VerifyAction,
  VerifyActionInput,
  VerifyPayloadInput,
  VerifyQueueInput,
  VerifyQueueResult,
} from '../../shared/types';
import { applyOcrItemChanges, normalizeOcrJson, OcrItemMatchError } from '../services/json-mapping';
import { ensureDefaultMapping, ensureSettings } from './settings';

type OcrVerifyCategory = OcrMappingProfile & {
  id?: string | number;
  name?: string;
  title?: string;
  callbackUrl?: string;
  callbackApiKey?: string;
  callbackTimeoutMs?: number;
  acceptStatus?: string;
  rejectStatus?: string;
  columnMappings?: OcrColumnMapping;
  enabled?: boolean;
};

const RELATION_FIELD_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray']);
const NUMERIC_FIELD_TYPES = new Set(['integer', 'bigInt', 'float', 'double', 'decimal']);

function sanitizeColumnMappings(raw: unknown): OcrColumnMapping {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: OcrColumnMapping = {};
  for (const [key, target] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.trim();
    const cleanTarget = typeof target === 'string' ? target.trim() : '';
    if (cleanKey && cleanTarget) {
      result[cleanKey] = cleanTarget;
    }
  }
  return result;
}

function coerceColumnValue(rawValue: unknown, fieldType?: string): unknown {
  if (rawValue === undefined) return undefined;
  if (rawValue === null) return null;
  if (fieldType && NUMERIC_FIELD_TYPES.has(fieldType)) {
    if (typeof rawValue === 'number') {
      return Number.isFinite(rawValue) ? rawValue : undefined;
    }
    if (typeof rawValue === 'string') {
      const cleaned = rawValue.replace(/,/g, '').trim();
      if (!cleaned) return null;
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  }
  if (fieldType === 'boolean') {
    if (typeof rawValue === 'boolean') return rawValue;
    if (typeof rawValue === 'string') {
      const lower = rawValue.trim().toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 'yes') return true;
      if (lower === 'false' || lower === '0' || lower === 'no') return false;
    }
    return undefined;
  }
  if (typeof rawValue === 'object') {
    return JSON.stringify(rawValue);
  }
  return String(rawValue);
}

type CategoryMapping = OcrMappingProfile & {
  id?: string | number;
  name?: string;
  title?: string;
};

function getValues(ctx: Context) {
  return { ...(ctx.action.params || {}), ...(ctx.action.params.values || {}) };
}

function modelToJson(model: any) {
  return model?.toJSON ? model.toJSON() : model;
}

function getFirstString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

function buildPreviewAuthDownloadUrl(attachmentId: string | number, collection = 'attachments'): string {
  const params = new URLSearchParams({
    id: String(attachmentId),
    collection,
    mode: 'inline',
  });
  return `/api/filePreviewAuth:download?${params.toString()}`;
}

function resolveAttachmentPreview(
  value: unknown,
  fieldTarget?: string,
): {
  pdfUrl: string | null;
  attachmentId: string | number | null;
  filename?: string;
  mimetype?: string;
  fileCollection: string;
} {
  const fileCollection = fieldTarget === 'aiFiles' ? 'aiFiles' : 'attachments';
  const isFileRelation = fieldTarget === 'attachments' || fieldTarget === 'aiFiles';
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) {
    return { pdfUrl: null, attachmentId: null, fileCollection };
  }
  if (typeof first === 'string') {
    return { pdfUrl: first, attachmentId: null, fileCollection };
  }
  if (typeof first !== 'object') {
    return { pdfUrl: null, attachmentId: null, fileCollection };
  }

  const record = first as Record<string, unknown>;
  const attachmentId = normalizeAttachmentId(record.attachmentId ?? record.id ?? record.uid);
  const rawUrl = getFirstString(record.url, record.preview, record.thumbnail, record.path);
  const filename = getFirstString(record.filename, record.name, record.title) || undefined;
  const mimetype = getFirstString(record.mimetype, record.type) || undefined;

  if (attachmentId != null && (isFileRelation || !rawUrl || !/^https?:\/\//i.test(rawUrl))) {
    return {
      pdfUrl: buildPreviewAuthDownloadUrl(attachmentId, fileCollection),
      attachmentId,
      filename,
      mimetype,
      fileCollection,
    };
  }

  return {
    pdfUrl: rawUrl || (attachmentId != null ? buildPreviewAuthDownloadUrl(attachmentId, fileCollection) : null),
    attachmentId,
    filename,
    mimetype,
    fileCollection,
  };
}

function normalizeAttachmentId(value: unknown): string | number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) ? trimmed : null;
  }

  return null;
}

function assertSafeFieldName(ctx: Context, fieldName: string | undefined, label: string) {
  if (!fieldName) return;
  if (fieldName.includes('.') || fieldName.includes('[') || fieldName.includes(']') || fieldName === '__proto__') {
    ctx.throw(400, `${label} must be a direct collection field`);
  }
}

function assertCollectionFields(ctx: Context, input: VerifyPayloadInput) {
  const collection = ctx.db.getCollection(input.collection);
  if (!collection) ctx.throw(400, `Unknown collection: ${input.collection}`);

  const fields = [
    ['pdfField', input.pdfField],
    ['jsonField', input.jsonField],
    ['statusField', input.statusField],
  ] as const;
  for (const [label, fieldName] of fields) {
    assertSafeFieldName(ctx, fieldName, label);
    if (fieldName && !collection.getField(fieldName)) {
      ctx.throw(400, `${label} does not exist in collection ${input.collection}: ${fieldName}`);
    }
  }

  return collection;
}

function getCurrentRoles(ctx: Context) {
  const state: any = ctx.state || {};
  if (state.currentRoles?.length) return state.currentRoles;
  if (state.currentRole) return [state.currentRole];
  const user = state.currentUser?.toJSON ? state.currentUser.toJSON() : state.currentUser;
  const roles = user?.roles?.map?.((role: any) => role.name || role) || [];
  return roles.length ? roles : ['anonymous'];
}

async function getAclParams(ctx: Context, collection: string, action: 'get' | 'update') {
  const actionParams: any = {};
  const actionCtx: any = {
    app: ctx.app,
    db: ctx.db,
    database: (ctx as any).database ?? ctx.db,
    request: (ctx as any).request,
    req: (ctx as any).req,
    state: {
      ...(ctx.state || {}),
      currentRoles: getCurrentRoles(ctx),
      currentUser: (ctx.state as any)?.currentUser?.toJSON
        ? (ctx.state as any).currentUser.toJSON()
        : (ctx.state as any)?.currentUser,
    },
    action: {
      actionName: action,
      name: action,
      resourceName: collection,
      params: actionParams,
      mergeParams(params: any) {
        Object.assign(actionParams, params || {});
      },
    },
    permission: {},
    getCurrentRepository() {
      return ctx.db.getRepository(collection);
    },
    throw(...args: any[]) {
      ctx.throw(...args);
    },
  };

  await ctx.app.acl.getActionParams(actionCtx);
  return {
    can: actionCtx.permission?.can,
    params: actionCtx.permission?.parsedParams || actionCtx.permission?.can?.params || actionParams || {},
  };
}

function assertFieldAcl(ctx: Context, acl: any, fields: string[], action: 'get' | 'update') {
  const allowedFields = acl?.params?.fields;
  const allowedAppends = acl?.params?.appends || [];
  if (!Array.isArray(allowedFields) || allowedFields.length === 0) return;
  if (allowedFields.includes('*')) return;
  const allowed = new Set([...allowedFields, ...allowedAppends]);
  const denied = fields.filter(Boolean).filter((field) => !allowed.has(field));
  if (denied.length) {
    ctx.throw(403, `No ${action} permission for field(s): ${denied.join(', ')}`);
  }
}

function aclFilter(acl: any) {
  return acl?.params?.filter ? { ...acl.params.filter } : undefined;
}

async function getMapping(ctx: Context, input: VerifyPayloadInput): Promise<CategoryMapping> {
  const category = await getCategory(ctx, input);
  if (category) return categoryToMapping(category);

  const repo = ctx.db.getRepository(COLLECTION.mappingProfiles);
  let row: any = null;
  if (input.mappingProfileId) row = await repo.findOne({ filterByTk: input.mappingProfileId });
  if (!row && input.mappingProfileName) row = await repo.findOne({ filter: { name: input.mappingProfileName } });
  if (!row) row = await ensureDefaultMapping(ctx.db);
  return modelToJson(row);
}

async function getCategory(ctx: Context, input: VerifyPayloadInput): Promise<OcrVerifyCategory | null> {
  if (!input.categoryId && !input.categoryName) return null;

  const repo = ctx.db.getRepository(COLLECTION.categories);
  let row = input.categoryId ? await repo.findOne({ filterByTk: input.categoryId }) : null;
  if (!row && input.categoryName) {
    row = await repo.findOne({ filter: { name: input.categoryName } });
  }
  if (!row) {
    ctx.throw(400, 'OCR verify category not found');
  }

  const category = modelToJson(row) as OcrVerifyCategory;
  if (category.enabled === false) {
    ctx.throw(400, 'OCR verify category is disabled');
  }
  return category;
}

function categoryToMapping(category: OcrVerifyCategory): CategoryMapping {
  return {
    id: category.id,
    name: category.name,
    title: category.title,
    itemsPath: category.itemsPath,
    idPath: category.idPath,
    keyPath: category.keyPath,
    valuePath: category.valuePath,
    pagePath: category.pagePath,
    rectPath: category.rectPath,
    pointsPath: category.pointsPath,
    confidencePath: category.confidencePath,
    statusPath: category.statusPath,
  };
}

function maskCategory(category: OcrVerifyCategory | null) {
  if (!category) return undefined;
  return {
    ...category,
    callbackApiKey: undefined,
    callbackApiKeySet: !!category.callbackApiKey,
  };
}

function applyCategorySettings(settings: any, category: OcrVerifyCategory | null) {
  if (!category) return settings;
  return {
    ...settings,
    callbackUrl: category.callbackUrl || settings.callbackUrl,
    callbackApiKey: category.callbackApiKey || settings.callbackApiKey,
    callbackTimeoutMs: category.callbackTimeoutMs || settings.callbackTimeoutMs,
    acceptStatus: category.acceptStatus || settings.acceptStatus,
    rejectStatus: category.rejectStatus || settings.rejectStatus,
  };
}

async function getRecord(ctx: Context, input: VerifyPayloadInput, acl: any) {
  if (input.dataSource && input.dataSource !== 'main') {
    ctx.throw(400, 'Only the main data source is supported in the first OCR verify block version');
  }
  if (!input.collection || !input.recordId) ctx.throw(400, 'collection and recordId are required');
  assertCollectionFields(ctx, input);

  const repo = ctx.db.getRepository(input.collection);
  const record = await repo.findOne({
    filterByTk: input.recordId,
    filter: aclFilter(acl),
    appends: input.pdfField ? [input.pdfField] : [],
    context: ctx,
  });
  if (!record) ctx.throw(404, `Record not found or not accessible: ${input.collection}/${input.recordId}`);
  return { repo, record, json: modelToJson(record) };
}

function cloneJson(value: any) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

async function invokeCallback(ctx: Context, settings: any, payload: any) {
  const callbackUrl = settings.callbackUrl;
  if (!callbackUrl) return { callbackUrl: '', callbackStatus: 'skipped', callbackResponse: '' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), settings.callbackTimeoutMs || 15000);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.callbackApiKey) headers['X-API-Key'] = settings.callbackApiKey;
    const response = await fetch(callbackUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    return {
      callbackUrl,
      callbackStatus: String(response.status),
      callbackResponse: text.slice(0, 5000),
    };
  } catch (err: any) {
    return {
      callbackUrl,
      callbackStatus: 'error',
      callbackResponse: err?.message || String(err),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function getPayload(ctx: Context, next: Next) {
  const input = getValues(ctx) as VerifyPayloadInput;
  if (!input.collection || !input.recordId) ctx.throw(400, 'collection and recordId are required');
  if (!input.pdfField || !input.jsonField) ctx.throw(400, 'pdfField and jsonField are required');

  const acl = await getAclParams(ctx, input.collection, 'get');
  assertFieldAcl(ctx, acl, [input.pdfField, input.jsonField, input.statusField].filter(Boolean), 'get');

  const collection = assertCollectionFields(ctx, input);
  const pdfFieldDef = collection.getField(input.pdfField);
  const fieldTarget = typeof pdfFieldDef?.options?.target === 'string' ? pdfFieldDef.options.target : undefined;

  const { json } = await getRecord(ctx, input, acl);
  const baseSettings = modelToJson(await ensureSettings(ctx.db));
  const category = await getCategory(ctx, input);
  const effectiveSettings = applyCategorySettings(baseSettings, category);
  const mapping = category ? categoryToMapping(category) : await getMapping(ctx, input);

  const resolvedPreview = resolveAttachmentPreview(json[input.pdfField], fieldTarget);
  const { attachmentId, fileCollection } = resolvedPreview;
  let { filename, mimetype } = resolvedPreview;

  if (attachmentId != null && (!filename || !mimetype)) {
    const fileRepo = ctx.db.getRepository(fileCollection);
    const fileRecord = fileRepo ? await fileRepo.findOne({ filterByTk: attachmentId }) : null;
    if (fileRecord) {
      filename = filename || getFirstString(fileRecord.get('filename'), fileRecord.get('title')) || undefined;
      mimetype = mimetype || getFirstString(fileRecord.get('mimetype')) || undefined;
    }
  }

  let ocrStatus = 'no-ocr';
  let ocrError = null;
  let ocrRawData = null;

  const ocrResultRepo = ctx.db.getRepository('attachmentOcrResults');
  if (attachmentId && ocrResultRepo) {
    const ocrRecord = await ocrResultRepo.findOne({
      filter: { attachmentId },
    });
    if (ocrRecord) {
      ocrStatus = ocrRecord.get('status') || 'no-ocr';
      ocrError = ocrRecord.get('error') || null;
      ocrRawData = ocrRecord.get('data') || null;
    }
  }

  let ocrJson = json[input.jsonField];
  if (!ocrJson && ocrRawData) {
    ocrJson = ocrRawData;
  }
  const items = normalizeOcrJson(ocrJson, mapping);

  const currentStatus = input.statusField ? json[input.statusField] : undefined;
  const acceptStatus = effectiveSettings.acceptStatus || 'accepted';
  const rejectStatus = effectiveSettings.rejectStatus || 'rejected';
  let latestReason: string | undefined;
  const historyRepo = ctx.db.getRepository(COLLECTION.histories);
  if (historyRepo) {
    const latestHistory = await historyRepo.findOne({
      filter: { collectionName: input.collection, recordId: String(input.recordId) },
      sort: ['-createdAt', '-id'],
    });
    if (latestHistory && latestHistory.get('action') === 'reject') {
      const storedReason = latestHistory.get('reason');
      if (typeof storedReason === 'string' && storedReason.trim()) {
        latestReason = storedReason.trim();
      }
    }
  }

  ctx.body = {
    dataSource: input.dataSource || 'main',
    collection: input.collection,
    recordId: input.recordId,
    pdfField: input.pdfField,
    jsonField: input.jsonField,
    statusField: input.statusField,
    status: currentStatus,
    acceptStatus,
    rejectStatus,
    latestReason,
    pdfUrl: resolvedPreview.pdfUrl,
    attachmentId,
    filename,
    mimetype,
    ocrStatus,
    ocrError,
    data: ocrJson,
    items,
    mapping,
    category: maskCategory(category),
  };
  await next();
}

async function runAction(ctx: Context, action: VerifyAction) {
  const input = getValues(ctx) as VerifyActionInput;
  if (!input.collection || !input.recordId) ctx.throw(400, 'collection and recordId are required');
  if (!input.jsonField) ctx.throw(400, 'jsonField is required');

  const baseSettings = modelToJson(await ensureSettings(ctx.db));
  const category = await getCategory(ctx, input);
  const settings = applyCategorySettings(baseSettings, category);
  const mapping = category ? categoryToMapping(category) : await getMapping(ctx, input);
  const readAcl = await getAclParams(ctx, input.collection, 'get');
  const updateAcl = await getAclParams(ctx, input.collection, 'update');
  assertFieldAcl(ctx, readAcl, [input.pdfField, input.jsonField, input.statusField].filter(Boolean), 'get');
  assertFieldAcl(ctx, updateAcl, [input.jsonField, input.statusField].filter(Boolean), 'update');

  const collection = ctx.db.getCollection(input.collection);
  const primaryKey = collection?.model?.primaryKeyAttribute || 'id';

  const { record, json } = await getRecord(ctx, input, updateAcl);
  const beforeJson = cloneJson(json[input.jsonField]);
  const afterJson = cloneJson(input.data ?? beforeJson ?? {});
  let changedItems: ReturnType<typeof applyOcrItemChanges> = [];
  if (input.items?.length) {
    try {
      changedItems = applyOcrItemChanges(afterJson, mapping, input.items);
    } catch (error) {
      if (error instanceof OcrItemMatchError) ctx.throw(400, ctx.t(error.message, { ns: 'plugin-ocr-verify-block' }));
      throw error;
    }
  }

  const finalItems = normalizeOcrJson(afterJson, mapping) as NormalizedOcrItem[];
  const values: Record<string, unknown> = { [input.jsonField]: afterJson };
  let status = input.status;
  if (action === 'accept') status = input.status || settings.acceptStatus || 'accepted';
  if (action === 'reject') status = input.status || settings.rejectStatus || 'rejected';
  if (status && input.statusField) values[input.statusField] = status;

  const reason = action === 'reject' && typeof input.reason === 'string' ? input.reason.trim() : undefined;

  const mergedColumnMappings: OcrColumnMapping = {
    ...sanitizeColumnMappings(category?.columnMappings),
    ...sanitizeColumnMappings(input.columnMappings),
  };
  const mappedColumns: Record<string, unknown> = {};
  if (action === 'accept' && collection && Object.keys(mergedColumnMappings).length > 0) {
    for (const [ocrKeyOrId, targetCol] of Object.entries(mergedColumnMappings)) {
      assertSafeFieldName(ctx, targetCol, 'columnMappings target');
      if (targetCol === primaryKey) {
        ctx.throw(400, `Cannot map OCR field into primary key: ${targetCol}`);
      }
      const fieldDef = collection.getField(targetCol);
      if (!fieldDef) {
        ctx.throw(400, `Mapped target field does not exist in collection ${input.collection}: ${targetCol}`);
      }
      if (RELATION_FIELD_TYPES.has(fieldDef.type)) {
        ctx.throw(400, `Mapped target field must be a scalar column, not relation: ${targetCol}`);
      }
      assertFieldAcl(ctx, updateAcl, [targetCol], 'update');

      const matchedItem = finalItems.find((item) => item.id === ocrKeyOrId || item.key === ocrKeyOrId);
      if (!matchedItem) continue;
      const coerced = coerceColumnValue(matchedItem.value, fieldDef.type);
      if (coerced !== undefined) {
        values[targetCol] = coerced;
        mappedColumns[targetCol] = coerced;
      }
    }
  }

  await record.update(values, {
    fields: Object.keys(values),
    context: ctx,
  });

  const callbackPayload = {
    event: `ocr.verify.${action}`,
    dataSource: input.dataSource || 'main',
    collection: input.collection,
    recordId: input.recordId,
    categoryId: input.categoryId,
    categoryName: input.categoryName,
    status,
    reason,
    jsonField: input.jsonField,
    pdfField: input.pdfField,
    data: afterJson,
    changedItems,
    mappedColumns: Object.keys(mappedColumns).length > 0 ? mappedColumns : undefined,
  };
  const callback =
    action === 'saveDraft'
      ? { callbackUrl: '', callbackStatus: 'skipped', callbackResponse: '' }
      : await invokeCallback(ctx, settings, callbackPayload);

  const history = await ctx.db.getRepository(COLLECTION.histories).create({
    values: {
      dataSource: input.dataSource || 'main',
      collectionName: input.collection,
      recordId: String(input.recordId),
      categoryId: input.categoryId ? String(input.categoryId) : undefined,
      categoryName: input.categoryName,
      pdfField: input.pdfField,
      jsonField: input.jsonField,
      statusField: input.statusField,
      action,
      status,
      reason,
      beforeJson,
      afterJson,
      changedItems,
      mappedColumns: Object.keys(mappedColumns).length > 0 ? mappedColumns : undefined,
      ...callback,
    },
  });

  ctx.body = {
    ok: true,
    action,
    status,
    reason,
    data: afterJson,
    items: finalItems,
    mappedColumns,
    history: modelToJson(history),
    callback,
    category: maskCategory(category),
  };
}

export async function replayCallback(ctx: Context, next: Next) {
  const values = getValues(ctx);
  const historyId = values.historyId ?? values.filterByTk;
  if (!historyId) {
    ctx.throw(400, 'historyId is required');
  }

  const historyRepo = ctx.db.getRepository(COLLECTION.histories);
  const historyRecord = await historyRepo.findOne({ filterByTk: historyId });
  if (!historyRecord) {
    ctx.throw(404, 'OCR verify history not found');
  }

  const historyJson = modelToJson(historyRecord);
  const collectionName = String(historyJson.collectionName || '');
  const recordId = String(historyJson.recordId || '');
  if (!collectionName || !recordId || !ctx.db.getCollection(collectionName)) {
    ctx.throw(400, 'Invalid collection on history record');
  }

  const readAcl = await getAclParams(ctx, collectionName, 'get');
  const accessible = await ctx.db.getRepository(collectionName).findOne({
    filterByTk: recordId,
    filter: aclFilter(readAcl),
    context: ctx,
  });
  if (!accessible) {
    ctx.throw(403, 'No permission to replay callback for this record');
  }

  const baseSettings = modelToJson(await ensureSettings(ctx.db));
  let category: OcrVerifyCategory | null = null;
  if (historyJson.categoryId || historyJson.categoryName) {
    const catRepo = ctx.db.getRepository(COLLECTION.categories);
    const catRow = historyJson.categoryId
      ? await catRepo.findOne({ filterByTk: historyJson.categoryId })
      : await catRepo.findOne({ filter: { name: historyJson.categoryName } });
    if (catRow) {
      category = modelToJson(catRow) as OcrVerifyCategory;
    }
  }
  const settings = applyCategorySettings(baseSettings, category);
  if (!settings.callbackUrl) {
    ctx.throw(400, 'Callback URL is not configured');
  }

  const callbackPayload = {
    event: `ocr.verify.${historyJson.action}`,
    replayed: true,
    dataSource: historyJson.dataSource || 'main',
    collection: collectionName,
    recordId,
    categoryId: historyJson.categoryId,
    categoryName: historyJson.categoryName,
    status: historyJson.status,
    reason: historyJson.reason,
    jsonField: historyJson.jsonField,
    pdfField: historyJson.pdfField,
    data: historyJson.afterJson,
    changedItems: historyJson.changedItems,
    mappedColumns: historyJson.mappedColumns,
  };

  const callback = await invokeCallback(ctx, settings, callbackPayload);
  await historyRecord.update(callback);

  ctx.body = {
    ok: callback.callbackStatus !== 'error',
    callback,
    history: modelToJson(historyRecord),
  };
  await next();
}

export async function listQueue(ctx: Context, next: Next) {
  const input = getValues(ctx) as VerifyQueueInput;
  if (input.dataSource && input.dataSource !== 'main') {
    ctx.throw(400, 'Only the main data source is supported');
  }
  if (!input.collection) {
    ctx.throw(400, 'collection is required');
  }
  const collection = ctx.db.getCollection(input.collection);
  if (!collection) {
    ctx.throw(400, `Unknown collection: ${input.collection}`);
  }
  if (input.statusField) {
    assertSafeFieldName(ctx, input.statusField, 'statusField');
    if (!collection.getField(input.statusField)) {
      ctx.throw(400, `statusField does not exist in collection ${input.collection}: ${input.statusField}`);
    }
  }

  const readAcl = await getAclParams(ctx, input.collection, 'get');
  if (input.statusField) {
    assertFieldAcl(ctx, readAcl, [input.statusField], 'get');
  }

  const baseSettings = modelToJson(await ensureSettings(ctx.db));
  const category = await getCategory(ctx, {
    collection: input.collection,
    recordId: input.currentRecordId ?? 0,
    pdfField: '',
    jsonField: '',
    categoryId: input.categoryId,
    categoryName: input.categoryName,
  });
  const settings = applyCategorySettings(baseSettings, category);
  const settledStatuses = new Set(
    [settings.acceptStatus || 'accepted', settings.rejectStatus || 'rejected'].map((s) => String(s)),
  );

  const pk = collection.model?.primaryKeyAttribute || 'id';
  const rows = await ctx.db.getRepository(input.collection).find({
    filter: aclFilter(readAcl),
    fields: input.statusField ? [pk, input.statusField] : [pk],
    sort: [pk],
    limit: 200,
    context: ctx,
  });

  const currentStr = input.currentRecordId == null ? '' : String(input.currentRecordId);
  const queueIds: Array<string | number> = [];
  for (const row of rows) {
    const rawJson = modelToJson(row) as Record<string, unknown>;
    const rowId = rawJson[pk];
    if (typeof rowId !== 'string' && typeof rowId !== 'number') continue;
    if (!input.statusField) {
      queueIds.push(rowId);
      continue;
    }
    const rowStatus = rawJson[input.statusField];
    const isSettled = rowStatus != null && settledStatuses.has(String(rowStatus));
    if (!isSettled || String(rowId) === currentStr) {
      queueIds.push(rowId);
    }
  }

  const currentIndex = currentStr ? queueIds.findIndex((id) => String(id) === currentStr) : -1;
  const result: VerifyQueueResult = {
    ids: queueIds,
    total: queueIds.length,
    currentIndex,
    prevRecordId: currentIndex > 0 ? queueIds[currentIndex - 1] : null,
    nextRecordId: currentIndex >= 0 && currentIndex < queueIds.length - 1 ? queueIds[currentIndex + 1] : null,
  };
  ctx.body = result;
  await next();
}

export async function saveDraft(ctx: Context, next: Next) {
  await runAction(ctx, 'saveDraft');
  await next();
}

export async function accept(ctx: Context, next: Next) {
  await runAction(ctx, 'accept');
  await next();
}

export async function reject(ctx: Context, next: Next) {
  await runAction(ctx, 'reject');
  await next();
}

export async function testCallback(ctx: Context, next: Next) {
  const settings = modelToJson(await ensureSettings(ctx.db));
  const values = getValues(ctx);
  const callbackUrl = values.callbackUrl || settings.callbackUrl;
  const callbackApiKey = values.callbackApiKey || (callbackUrl === settings.callbackUrl ? settings.callbackApiKey : '');
  const result = await invokeCallback(
    ctx,
    { ...settings, ...values, callbackUrl, callbackApiKey },
    {
      event: 'ocr.verify.test',
      ok: true,
      sentAt: new Date().toISOString(),
    },
  );
  ctx.body = { ok: result.callbackStatus !== 'error', ...result };
  await next();
}
