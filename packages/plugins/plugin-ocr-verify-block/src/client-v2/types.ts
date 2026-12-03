/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { NormalizedOcrItem, OcrColumnMapping, VerifyPayloadInput, VerifyQueueResult } from '../shared/types';

export type OcrItem = Omit<NormalizedOcrItem, 'value'> & { value: unknown };

export type OcrBlockProps = Partial<VerifyPayloadInput> & {
  sourceMode?: 'currentRecord' | 'manualRecord' | 'workflowTask';
  closeOnSettle?: boolean;
};

export type OcrSettings = {
  pdfjsCdnUrl?: string;
  pdfjsWorkerUrl?: string;
  callbackUrl?: string;
  callbackApiKey?: string;
  callbackTimeoutMs?: number;
  acceptStatus?: string;
  rejectStatus?: string;
  autoSave?: boolean;
};

export type OcrPayload = {
  data?: unknown;
  items?: OcrItem[];
  pdfUrl?: string;
  attachmentId?: string | number | null;
  filename?: string;
  mimetype?: string;
  status?: string;
  acceptStatus?: string;
  rejectStatus?: string;
  latestReason?: string;
  ocrStatus?: string;
  ocrError?: string | null;
  category?: {
    id?: string | number;
    name?: string;
    title?: string;
    callbackUrl?: string;
    callbackApiKeySet?: boolean;
    columnMappings?: OcrColumnMapping;
  };
};

export type OcrHistoryRow = {
  id: string | number;
  collectionName: string;
  recordId: string;
  categoryId?: string;
  categoryName?: string;
  action: string;
  status?: string;
  reason?: string;
  beforeJson?: unknown;
  afterJson?: unknown;
  changedItems?: Array<{ path?: string; id?: string; key?: string; value?: unknown }>;
  mappedColumns?: Record<string, unknown>;
  callbackUrl?: string;
  callbackStatus?: string;
  callbackResponse?: string;
  createdAt?: string;
  createdBy?: { id?: string | number; nickname?: string; username?: string };
};

export type OcrQueueState = VerifyQueueResult;

export type OcrStatus = { status?: string; error?: string | null };

export type OcrMonitorRow = {
  id: string | number;
  attachmentId: string | number;
  status?: string;
  error?: string;
  createdAt?: string;
  attachment?: { filename?: string; size?: number; mimetype?: string };
};
