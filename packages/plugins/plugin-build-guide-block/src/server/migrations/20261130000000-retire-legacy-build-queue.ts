/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';
import { DataTypes, Op } from '@nocobase/database';

export default class RetireLegacyBuildQueue extends Migration {
  on = 'afterLoad';

  async up() {
    const spaceCollection = this.db.getCollection('aiBuildGuideSpaces');
    if (!spaceCollection) return;
    const runCollection = this.db.getCollection('aiBuildGuideRuns');
    const pageCollection = this.db.getCollection('aiBuildGuidePages');
    const query = this.db.sequelize.getQueryInterface();
    const now = new Date();

    await this.db.sequelize.transaction(async (transaction) => {
      await query.changeColumn(
        spaceCollection.getTableNameWithSchema(),
        'engine',
        { type: DataTypes.STRING, defaultValue: 'workflow' },
        { transaction },
      );

      // Mark any completed Space as published even if 20261128000000 already flipped its engine to 'workflow'.
      await spaceCollection.model.update(
        { published: true },
        {
          where: {
            status: 'completed',
            [Op.or]: [{ published: false }, { published: null }],
          },
          transaction,
        },
      );
      await spaceCollection.model.update(
        { engine: 'workflow' },
        { where: { [Op.or]: [{ engine: { [Op.ne]: 'workflow' } }, { engine: null }] }, transaction },
      );

      if (pageCollection) {
        await pageCollection.model.update(
          { published: true },
          {
            where: {
              status: 'completed',
              runId: null,
              [Op.or]: [{ published: false }, { published: null }],
            },
            transaction,
          },
        );
      }

      if (!runCollection) return;
      await query.changeColumn(
        runCollection.getTableNameWithSchema(),
        'engine',
        { type: DataTypes.STRING, defaultValue: 'workflow' },
        { transaction },
      );

      const activeWorkflowRuns = await runCollection.model.findAll({
        where: { engine: 'workflow', status: { [Op.in]: ['queued', 'running', 'unknown'] } },
        attributes: ['id'],
        transaction,
      });
      const activeWorkflowRunIds = activeWorkflowRuns.map((row) => String(row.get('id')));

      await runCollection.model.update(
        { status: 'failed', stage: 'failed', errorCode: 'BUILD_FAILED', finishedAt: now },
        {
          where: {
            [Op.or]: [{ engine: { [Op.ne]: 'workflow' } }, { engine: null }],
            status: { [Op.in]: ['queued', 'running'] },
          },
          transaction,
        },
      );

      await spaceCollection.model.update(
        {
          status: 'error',
          buildPhase: 'failed',
          buildLog: 'BUILD_FAILED',
          activeRunId: null,
          buildHeartbeatAt: now,
          buildWorkerId: null,
        },
        {
          where: {
            status: 'building',
            ...(activeWorkflowRunIds.length
              ? { [Op.or]: [{ activeRunId: null }, { activeRunId: { [Op.notIn]: activeWorkflowRunIds } }] }
              : {}),
          },
          transaction,
        },
      );

      if (pageCollection) {
        const activePageGuard = activeWorkflowRunIds.length
          ? { [Op.or]: [{ runId: null }, { runId: { [Op.notIn]: activeWorkflowRunIds } }] }
          : {};
        await pageCollection.model.update(
          { status: 'error', buildLog: 'BUILD_FAILED' },
          { where: { status: 'pending', ...activePageGuard }, transaction },
        );
      }
    });
  }
}
