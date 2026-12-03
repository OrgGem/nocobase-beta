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

export type ConsumerState = 'receiving' | 'stopped' | 'unverified';

export interface QueueObservation {
  required: boolean;
  state: ConsumerState;
  route?: string;
}

export interface QueueCoverageRow {
  process: string;
  state: ConsumerState;
  nodes: Array<{ nodeId: string; hostname: string; state: ConsumerState; route?: string }>;
}
