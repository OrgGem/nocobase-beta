/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type VerifyAction = 'saveDraft' | 'accept' | 'reject';

export interface OcrPoint {
  x: number;
  y: number;
}

export interface OcrRect {
  x: number;
  y: number;
  width: number;
  height: number;
  unit?: 'px' | 'point' | 'normalized' | string;
}

export interface NormalizedOcrItem {
  path?: string;
  id?: string;
  key: string;
  value: unknown;
  page?: number;
  rect?: OcrRect;
  points?: OcrPoint[];
  confidence?: number;
  status?: string;
}

export interface OcrMappingProfile {
  itemsPath: string;
  idPath?: string;
  keyPath: string;
  valuePath: string;
  pagePath?: string;
  rectPath?: string;
  pointsPath?: string;
  confidencePath?: string;
  statusPath?: string;
}

export type OcrColumnMapping = Record<string, string>;

export interface VerifyPayloadInput {
  dataSource?: string;
  collection: string;
  recordId: string | number;
  pdfField: string;
  jsonField: string;
  statusField?: string;
  categoryId?: string | number;
  categoryName?: string;
  mappingProfileId?: string | number;
  mappingProfileName?: string;
  columnMappings?: OcrColumnMapping;
}

export interface VerifyActionInput extends VerifyPayloadInput {
  action?: VerifyAction;
  data?: unknown;
  items?: Array<Partial<NormalizedOcrItem>>;
  status?: string;
  reason?: string;
  callbackUrl?: string;
}

export interface VerifyQueueInput {
  dataSource?: string;
  collection: string;
  statusField?: string;
  currentRecordId?: string | number;
  categoryId?: string | number;
  categoryName?: string;
}

export interface VerifyQueueResult {
  ids: Array<string | number>;
  total: number;
  currentIndex: number;
  prevRecordId: string | number | null;
  nextRecordId: string | number | null;
}
