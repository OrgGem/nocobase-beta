/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DEFAULT_MAPPING, DEFAULT_SETTINGS } from '../shared/constants';
import type { OcrColumnMapping } from '../shared/types';

export const categoryFields = [
  ['name', 'Name (unique ID)', true],
  ['title', 'Title', true],
  ['description', 'Description'],
  ['callbackUrl', 'Callback URL'],
  ['acceptStatus', 'Accept status'],
  ['rejectStatus', 'Reject status'],
  ['itemsPath', 'Items path', true],
  ['idPath', 'ID path'],
  ['keyPath', 'Key path', true],
  ['valuePath', 'Value path', true],
  ['pagePath', 'Page path'],
  ['rectPath', 'Rectangle path'],
  ['pointsPath', 'Points path'],
  ['confidencePath', 'Confidence path'],
  ['statusPath', 'Status path'],
] as const;

type TextField = (typeof categoryFields)[number][0];

export type CategoryValues = Partial<Record<TextField, string>> & {
  enabled?: boolean;
  callbackApiKey?: string;
  callbackTimeoutMs?: number;
  clearCallbackApiKey?: boolean;
  columnMappings?: OcrColumnMapping;
};

export type Category = CategoryValues & { id: string | number };

export const categoryListFields = [
  'id',
  ...categoryFields.map(([name]) => name),
  'enabled',
  'callbackTimeoutMs',
  'columnMappings',
];

function cleanColumnMappings(raw?: OcrColumnMapping): OcrColumnMapping | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const cleaned: OcrColumnMapping = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    const val = typeof v === 'string' ? v.trim() : '';
    if (key && val) {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

export function newCategory(): CategoryValues {
  const { name: _name, title: _title, ...mapping } = DEFAULT_MAPPING;
  return {
    ...mapping,
    acceptStatus: DEFAULT_SETTINGS.acceptStatus,
    rejectStatus: DEFAULT_SETTINGS.rejectStatus,
    callbackTimeoutMs: DEFAULT_SETTINGS.callbackTimeoutMs,
    columnMappings: {},
  };
}

export function categoryValues(values: CategoryValues): CategoryValues {
  const result: CategoryValues = {};
  for (const [name] of categoryFields) if (values[name] !== undefined) result[name] = values[name];
  result.enabled = values.enabled;
  result.callbackTimeoutMs = values.callbackTimeoutMs;
  if (values.columnMappings !== undefined) {
    result.columnMappings = cleanColumnMappings(values.columnMappings) || {};
  }
  if (values.clearCallbackApiKey) result.callbackApiKey = '';
  else if (values.callbackApiKey) result.callbackApiKey = values.callbackApiKey;
  return result;
}
