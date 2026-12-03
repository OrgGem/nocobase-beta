/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-build-visualization-block';
export const WORKFLOW_KEY = 'build-visualization';
export const RUNS_COLLECTION = 'aiVisualizationBuildRuns';
export const STAGES = [
  {
    type: 'visualization-analyze',
    title: 'Analyze visualization',
  },
  {
    type: 'visualization-validate',
    title: 'Validate visualization',
  },
  {
    type: 'visualization-generate',
    title: 'Generate visualization',
  },
] as const;
