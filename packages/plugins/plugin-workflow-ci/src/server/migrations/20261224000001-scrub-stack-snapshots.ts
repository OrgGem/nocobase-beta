/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import { Migration } from '@nocobase/server';
import { CI_GATE_RUNS_COLLECTION } from '../../shared/constants';
import { withoutStackSnapshots } from '../services/EphemeralContainerService';

function hasSnapshots(value: unknown): value is object {
  return !!value && typeof value === 'object' && ('previousGoodSnapshot' in value || 'updatedGoodSnapshot' in value);
}

const BATCH_SIZE = 100;

/** Removes the stack env and compose file that earlier releases copied into gate runs and their workflow jobs. */
export default class ScrubStackSnapshots extends Migration {
  on = 'afterLoad';

  async up() {
    const runsRepo = this.db.getRepository(CI_GATE_RUNS_COLLECTION);
    const jobsRepo = this.db.getCollection('jobs') ? this.db.getRepository('jobs') : null;
    let lastId = 0;

    for (;;) {
      const runs = (await runsRepo.find({
        filter: { id: { $gt: lastId }, deployTargetSummary: { $ne: null } },
        fields: ['id', 'deployTargetSummary', 'executionId'],
        sort: ['id'],
        limit: BATCH_SIZE,
      })) as Model[];
      if (runs.length === 0) break;

      for (const run of runs) {
        lastId = Number(run.get('id'));
        const summary = run.get('deployTargetSummary');
        if (!hasSnapshots(summary)) continue;

        // Scrub jobs before the gate row so a retry after an interrupted run still reaches them.
        const executionId = run.get('executionId');
        if (executionId && jobsRepo) {
          const jobs = (await jobsRepo.find({
            filter: { executionId },
            fields: ['id', 'result'],
          })) as Model[];
          for (const job of jobs) {
            const result = job.get('result') as { promotion?: unknown } | null;
            if (!hasSnapshots(result?.promotion)) continue;
            await job.update(
              { result: { ...result, promotion: withoutStackSnapshots(result.promotion) } },
              { hooks: false },
            );
          }
        }

        await run.update({ deployTargetSummary: withoutStackSnapshots(summary) }, { hooks: false });
      }

      if (runs.length < BATCH_SIZE) break;
    }
  }
}
