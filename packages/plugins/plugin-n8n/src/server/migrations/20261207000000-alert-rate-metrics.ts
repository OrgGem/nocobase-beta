// SPDX-License-Identifier: Apache-2.0

import { Migration } from '@nocobase/server';

// Alert rules on cumulative counters (cpu seconds, failed jobs) fired forever once the counter passed the threshold.
// Point them at the per-second rate the collector already stores; thresholds keep their value and need a review.
const RENAMES: Record<string, string> = {
  cpu: 'cpuRate',
  queueFailed: 'queueFailRate',
};

export default class AlertRateMetricsMigration extends Migration {
  on = 'afterLoad';
  appVersion = '';

  async up() {
    const repo = this.db.getRepository('n8nAlertRules');
    for (const [from, to] of Object.entries(RENAMES)) {
      const updated = await repo.update({ filter: { metric: from }, values: { metric: to } });
      if (updated.length > 0) {
        this.app.logger.warn(`[plugin-n8n] moved n8n alert rules from "${from}" to "${to}"; review their thresholds.`);
      }
    }
  }
}
