/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ContextItem } from '@nocobase/plugin-ai/client-v2';
import { buildFilePreviewWorkContext, FILE_PREVIEW_WORK_CONTEXT_TYPE } from '../shared/previewHelpers';

export { FILE_PREVIEW_WORK_CONTEXT_TYPE };

export function createFilePreviewWorkContext(file: unknown, apiBaseUrl?: string): ContextItem {
  return buildFilePreviewWorkContext(file, apiBaseUrl);
}
