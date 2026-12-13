/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';

// Legacy migration kept as a no-op after dynamic worker orchestrator / workerTemplateVariables were removed in 1.8.0.
export default class extends Migration {
  on = 'afterLoad';

  async up() {
    // Intentionally empty to preserve migration history without touching legacy tables.
  }
}
