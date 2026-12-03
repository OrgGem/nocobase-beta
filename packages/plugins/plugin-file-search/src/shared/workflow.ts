/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-file-search';
export const WORKFLOW_KEY = 'file-search-index';
export const RUNS_COLLECTION = 'fileSearchIndexRuns';
export const STAGES = [
  {
    type: 'file-search-index',
    title: 'Index file',
  },
] as const;
