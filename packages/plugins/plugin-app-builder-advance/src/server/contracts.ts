/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { z } from 'zod';
import { createHash } from 'node:crypto';
import { object } from '../shared/constants';
import type { Dict, Operation, Decision } from '../shared/constants';

export const identifier = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_-]{0,119}$/)
  .refine((s) => !['__proto__', 'prototype', 'constructor'].includes(s));
export const fieldPath = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_-]{0,119}(?:\.[A-Za-z_][A-Za-z0-9_-]{0,119})?$/)
  .refine((s) => s.split('.').every((part) => !['__proto__', 'prototype', 'constructor'].includes(part)));
export const uid = z.string().regex(/^[\w-]{1,128}$/);
export const literal = z.union([
  z
    .string()
    .max(4000)
    .refine((s) => !s.includes('{{') && !s.includes('{{$')),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export const keyValue = z.union([z.string().min(1).max(256), z.number().int().safe()]);
export const changes = z
  .record(identifier, literal)
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 80);
const fieldList = z.array(identifier).min(1).max(80);
const uiFieldList = z.array(fieldPath).min(1).max(80);
export const condition = z
  .strictObject({
    field: identifier,
    operator: z.enum(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$includes', '$in']),
    value: z.union([literal, z.array(literal).min(1).max(200)]),
  })
  .refine((c) => (c.operator === '$in') === Array.isArray(c.value));
export const conditions = z.array(condition).max(40);
const resource = { dataSource: identifier.default('main'), collection: identifier };
export const rowInput = z.strictObject({
  ...resource,
  key: keyValue.optional(),
  where: conditions.optional(),
  useTableFilter: z.boolean().default(false),
  values: changes,
});
export const block = z
  .strictObject({
    key: identifier,
    type: z.enum([
      'table',
      'filterForm',
      'createForm',
      'editForm',
      'details',
      'list',
      'gridCard',
      'kanban',
      'calendar',
      'markdown',
      'iframe',
    ]),
    dataSource: identifier.default('main'),
    collection: identifier.optional(),
    title: z.string().min(1).max(180),
    fields: uiFieldList.optional(),
    content: z
      .string()
      .max(20000)
      .refine((s) => !s.includes('{{$'))
      .optional(),
    url: z
      .string()
      .min(1)
      .max(2000)
      .refine((s) => /^(https?:\/\/|\/)/i.test(s) && !s.includes('{{$'))
      .optional(),
    height: z.number().int().min(80).max(4000).optional(),
    groupField: identifier.optional(),
    titleField: identifier.optional(),
    startField: identifier.optional(),
    endField: identifier.optional(),
    colorField: identifier.optional(),
    defaultView: z.enum(['month', 'week', 'day', 'agenda']).optional(),
    actions: z.array(identifier).max(20).optional(),
    recordActions: z.array(identifier).max(20).optional(),
    filterTarget: z.string().min(1).max(128).optional(),
  })
  .refine((b) => {
    if (b.type === 'markdown') return true;
    if (b.type === 'iframe') return Boolean(b.url);
    return Boolean(b.collection);
  });
export const configureSettings = z
  .strictObject({
    title: z.string().max(180).optional(),
    description: z.string().max(500).optional(),
    displayTitle: z.boolean().optional(),
    pageSize: z.number().int().min(1).max(500).optional(),
    showRowNumbers: z.boolean().optional(),
    height: z.number().int().min(80).max(4000).optional(),
    heightMode: z.enum(['defaultHeight', 'specifyValue', 'fullHeight']).optional(),
    density: z.enum(['large', 'middle', 'small']).optional(),
    enableRowSelection: z.boolean().optional(),
    quickEdit: z.boolean().optional(),
    dragSort: z.boolean().optional(),
    dragSortBy: identifier.optional(),
    sorting: z
      .array(z.strictObject({ field: fieldPath, direction: z.enum(['asc', 'desc']) }))
      .max(10)
      .optional(),
    layout: z.enum(['vertical', 'horizontal', 'inline', 'list']).optional(),
    labelAlign: z.enum(['left', 'right']).optional(),
    labelWidth: z.union([z.string().max(32), z.number().int().min(20).max(800)]).optional(),
    labelWrap: z.boolean().optional(),
    colon: z.boolean().optional(),
    rowCount: z.number().int().min(1).max(12).optional(),
    content: z
      .string()
      .max(20000)
      .refine((s) => !s.includes('{{$'))
      .optional(),
    label: z.string().max(180).optional(),
    tooltip: z.string().max(500).optional(),
    width: z.number().int().min(40).max(2000).optional(),
    fixed: z.enum(['left', 'right']).optional(),
    sorter: z.boolean().optional(),
    editable: z.boolean().optional(),
    disabled: z.boolean().optional(),
    showLabel: z.boolean().optional(),
    clickToOpen: z.boolean().optional(),
  })
  .refine((x) => Object.keys(x).length > 0);
export const uiOperation = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('addField'),
      target: uid.optional(),
      field: fieldPath.optional(),
      fields: uiFieldList.optional(),
    })
    .refine((op) => Boolean(op.field) !== Boolean(op.fields)),
  z
    .strictObject({
      kind: z.literal('removeField'),
      target: uid.optional(),
      field: fieldPath.optional(),
      fields: uiFieldList.optional(),
      fieldUid: uid.optional(),
    })
    .refine((op) => Number(Boolean(op.field)) + Number(Boolean(op.fields)) + Number(Boolean(op.fieldUid)) === 1),
  z.strictObject({
    kind: z.literal('moveField'),
    target: uid.optional(),
    sourceField: fieldPath,
    targetField: fieldPath,
    position: z.enum(['before', 'after']).default('after'),
  }),
  z.strictObject({
    kind: z.literal('compose'),
    blocks: z.array(block).min(1).max(20),
    rows: z.array(z.array(uid).min(1).max(12)).min(1).max(100).optional(),
  }),
  z.strictObject({
    kind: z.literal('configure'),
    target: uid.optional(),
    settings: configureSettings,
  }),
  z.strictObject({
    kind: z.literal('addAction'),
    target: uid.optional(),
    actionType: identifier,
    scope: z.enum(['collection', 'record']).default('collection'),
    title: z.string().min(1).max(180).optional(),
  }),
  z.strictObject({ kind: z.literal('removeNode'), target: uid }),
  z.strictObject({ kind: z.literal('layout'), rows: z.array(z.array(uid).min(1).max(12)).min(1).max(100) }),
  z.strictObject({ kind: z.literal('bindWorkflow'), target: uid, workflowKey: uid }),
]);
export const uiInput = z.strictObject({ operations: z.array(uiOperation).min(1).max(80) });
export const recordNode = z
  .strictObject({
    ...resource,
    action: z.enum(['get', 'update']),
    key: keyValue.optional(),
    eventKeyField: identifier.optional(),
    values: changes.optional(),
    fields: fieldList.optional(),
  })
  .refine((n) => (n.key != null) !== !!n.eventKeyField && (n.action === 'update' ? !!n.values : !!n.fields));
const nodeBase = {
  key: identifier,
  title: z.string().min(1).max(180),
  after: identifier.optional(),
  branch: z.union([z.literal(0), z.literal(1)]).optional(),
};
export const nodeSpec = z.discriminatedUnion('type', [
  z.strictObject({ ...nodeBase, type: z.literal('record'), record: recordNode }),
  z.strictObject({
    ...nodeBase,
    type: z.literal('condition'),
    sourceNode: identifier,
    field: identifier,
    equals: literal,
  }),
  z.strictObject({ ...nodeBase, type: z.literal('end') }),
]);
const schedule = z.strictObject({
  type: z.literal('schedule'),
  startsOn: z.iso.datetime({ offset: true }),
  repeat: z.union([z.string().min(1).max(100), z.number().int().min(1000).safe()]).optional(),
  limit: z.number().int().positive().optional(),
});
const trigger = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('action'), ...resource }),
  schedule,
  z.strictObject({ type: z.literal('webhook'), variables: z.array(identifier).max(40).default([]) }),
]);
export const workflowInput = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('draft'),
    title: z.string().min(1).max(180),
    sourceId: keyValue.optional(),
    trigger,
    nodes: z.array(nodeSpec).min(1).max(40),
  }),
  z.strictObject({ mode: z.literal('enable'), workflowId: keyValue }),
]);
export const grantRule = z.strictObject({
  ...resource,
  action: z.enum(['get', 'update']),
  fields: fieldList,
  where: conditions.default([]),
});
export const grantInput = z.strictObject({
  workflowKey: uid,
  userId: keyValue,
  role: identifier,
  secretRef: z.string().regex(/^APP_BUILDER_KEY_[A-Z0-9_]+$/),
  triggers: z.array(z.enum(['schedule', 'webhook'])).min(1),
  rules: z.array(grantRule).min(1).max(80),
  enabled: z.boolean(),
});
export type Grant = z.infer<typeof grantInput>;
export type RowInput = z.infer<typeof rowInput>;
export type UiInput = z.infer<typeof uiInput>;
export type WorkflowInput = z.infer<typeof workflowInput>;
export type NodeSpec = z.infer<typeof nodeSpec>;
export type RecordNode = z.infer<typeof recordNode>;
export type Selection = {
  uid: string;
  kind: 'table' | 'tab' | 'block';
  pageUid: string;
  tabUid: string;
  filter?: Dict;
};
export type Actor = { id: string; role: string; roles: string[] };
export type PlanSpec = {
  ops: Operation[];
  domain: 'ui' | 'records' | 'workflow';
  input: Dict;
  selection?: Selection;
  before: string;
  preview: Dict;
  lock: string;
};
export function fault(key: string, status = 400): never {
  throw Object.assign(new Error(key), { status });
}
export function stable(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
  if (x !== null && typeof x === 'object')
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable(object(x)[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(x) ?? 'null';
}
export const hash = (x: unknown) => createHash('sha256').update(stable(x)).digest('hex');
export function defaultDecision(operation: Operation): Decision {
  return operation.startsWith('ui.') ? 'auto' : 'ask';
}
export function policy(operations: Operation[], rules: { operation: string; mode: Decision }[]): Decision {
  const modes = operations.map((operation) => {
    const matches = rules.filter((r) => r.operation === operation);
    return matches.some((r) => r.mode === 'block')
      ? 'block'
      : !matches.length
        ? defaultDecision(operation)
        : matches.some((r) => r.mode === 'ask')
          ? 'ask'
          : 'auto';
  });
  return modes.includes('block') ? 'block' : modes.includes('ask') ? 'ask' : 'auto';
}
export function filterFor(where: z.infer<typeof conditions> = []): Dict {
  return where.length ? { $and: where.map((c) => ({ [c.field]: { [c.operator]: c.value } })) } : {};
}
export function andFilters(...filters: (Dict | undefined)[]): Dict {
  const active = filters.filter((f) => f && Object.keys(f).length);
  return active.length ? { $and: active } : {};
}
