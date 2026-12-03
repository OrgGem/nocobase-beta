/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const runnerFeatures = ['Workflow AI Sandbox', 'Orchestrator Code Mode', 'Skill Hub'] as const;
export type RunnerFeature = (typeof runnerFeatures)[number];

export interface RunnerSnapshot {
  connection: 'Broker reachable' | 'Broker unreachable' | 'Invalid or missing URL' | 'Not used on this node';
  tokenConfigured: boolean;
  features: RunnerFeature[];
}

export interface RunnerHistory {
  feature: RunnerFeature;
  status: 'Success recorded' | 'No success recorded' | 'History unavailable';
  lastSuccessAt?: string;
}

export interface RunnerReport {
  nodes: Array<{ nodeId: string; hostname: string; runner?: RunnerSnapshot }>;
  history: RunnerHistory[];
}
