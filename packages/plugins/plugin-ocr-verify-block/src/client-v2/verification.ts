/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { APIClient } from '@nocobase/client-v2';
import type { VerifyAction, VerifyPayloadInput, VerifyQueueInput } from '../shared/types';
import type { OcrBlockProps, OcrHistoryRow, OcrItem, OcrPayload, OcrQueueState, OcrSettings, OcrStatus } from './types';

export type OcrRecordContext = {
  record?: Record<string, unknown>;
  collection?: {
    name?: string;
    dataSourceKey?: string;
    getFilterByTK?: (record: Record<string, unknown>) => unknown;
  };
  inputArgs?: { collectionName?: string; dataSourceKey?: string; filterByTk?: unknown };
};

export function resolveVerificationInput(props: OcrBlockProps, context: OcrRecordContext): Partial<VerifyPayloadInput> {
  const manual = props.sourceMode === 'manualRecord' || (!props.sourceMode && props.recordId != null);
  const collection = manual
    ? props.collection
    : props.collection || context.collection?.name || context.inputArgs?.collectionName;
  const sameCollection = !props.collection || props.collection === context.collection?.name;
  const record = sameCollection ? context.record : undefined;
  const contextKey = record
    ? context.collection?.getFilterByTK?.(record) ?? record.id
    : collection === context.inputArgs?.collectionName
      ? context.inputArgs?.filterByTk
      : undefined;
  const key = manual ? props.recordId : contextKey;
  return {
    dataSource: manual
      ? props.dataSource || 'main'
      : context.collection?.dataSourceKey || context.inputArgs?.dataSourceKey || 'main',
    collection,
    recordId: typeof key === 'string' || typeof key === 'number' ? key : undefined,
    pdfField: props.pdfField,
    jsonField: props.jsonField,
    statusField: props.statusField,
    categoryId: props.categoryId,
    categoryName: props.categoryName,
    mappingProfileId: props.mappingProfileId,
    mappingProfileName: props.mappingProfileName || 'default',
    columnMappings: props.columnMappings,
  };
}

type Response<T> = { data: { data: T } };
type ListResponse<T> = { data: { data: T[]; meta?: { count?: number } } };
type OcrApi = Pick<APIClient, 'request'>;

export async function loadVerification(api: OcrApi, input: VerifyPayloadInput) {
  const [settings, payload] = await Promise.all([
    api.request<unknown, Response<OcrSettings>>({ url: 'ocrVerifySettings:get', method: 'get' }),
    api.request<unknown, Response<OcrPayload>>({ url: 'ocrVerify:getPayload', method: 'post', data: input }),
  ]);
  return { settings: settings.data.data, payload: payload.data.data };
}

export async function submitVerification(
  api: OcrApi,
  action: VerifyAction,
  input: VerifyPayloadInput,
  data: unknown,
  items: OcrItem[],
  options?: { reason?: string },
) {
  const response = await api.request<
    unknown,
    Response<{
      status?: string;
      reason?: string;
      data?: unknown;
      items?: OcrItem[];
      mappedColumns?: Record<string, unknown>;
    }>
  >({
    url: `ocrVerify:${action}`,
    method: 'post',
    data: { ...input, data, items, ...(options?.reason !== undefined ? { reason: options.reason } : {}) },
  });
  return response.data.data;
}

export async function loadVerifyQueue(api: OcrApi, input: VerifyQueueInput): Promise<OcrQueueState> {
  const response = await api.request<unknown, Response<OcrQueueState>>({
    url: 'ocrVerify:listQueue',
    method: 'post',
    data: input,
  });
  return response.data.data;
}

export async function loadVerifyHistories(
  api: OcrApi,
  collectionName: string,
  recordId: string | number,
): Promise<OcrHistoryRow[]> {
  const response = await api.request<unknown, ListResponse<OcrHistoryRow>>({
    url: 'ocrVerifyHistories:list',
    method: 'get',
    params: {
      pageSize: 50,
      sort: ['-createdAt', '-id'],
      appends: ['createdBy'],
      filter: {
        collectionName,
        recordId: String(recordId),
      },
    },
  });
  return response.data?.data || [];
}

export async function replayVerifyCallback(api: OcrApi, historyId: string | number) {
  const response = await api.request<
    unknown,
    Response<{ ok: boolean; callback: { callbackStatus?: string; callbackResponse?: string }; history: OcrHistoryRow }>
  >({
    url: 'ocrVerify:replayCallback',
    method: 'post',
    data: { historyId },
  });
  return response.data.data;
}

export async function getOcrStatus(api: OcrApi, attachmentId: string | number): Promise<OcrStatus> {
  const response = await api.request<unknown, Response<{ data: OcrStatus }>>({
    url: 'filePreviewAuth:getOcrStatus',
    method: 'post',
    data: { attachmentId },
  });
  // file-preview-auth itself returns { data: status }; server dataWrapping adds the outer data envelope.
  return response.data.data.data;
}

export function formatOcrValue(value: unknown): string {
  if (value == null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
