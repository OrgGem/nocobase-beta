/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';
import { CI_GATE_RUNS_COLLECTION, CI_PIPELINES_COLLECTION } from '../../shared/constants';

export default class HardenWorkflowCiV020Migration extends Migration {
  on = 'afterLoad';

  private resolveTableName(collectionName: string): string | null {
    const col = this.db.getCollection(collectionName);
    if (!col?.model) return null;
    const rawTable = col.model.getTableName();
    return typeof rawTable === 'string' ? rawTable : rawTable.tableName;
  }

  private async ensureColumn(
    tableName: string,
    columnName: string,
    definition: { type: unknown; allowNull?: boolean; defaultValue?: unknown },
  ): Promise<void> {
    const qi = this.db.sequelize.getQueryInterface();
    const desc = await qi.describeTable(tableName).catch(() => null);
    if (!desc || Object.prototype.hasOwnProperty.call(desc, columnName)) {
      return;
    }
    await qi.addColumn(tableName, columnName, {
      allowNull: true,
      ...definition,
    } as never);
  }

  async up() {
    const pipesTable = this.resolveTableName(CI_PIPELINES_COLLECTION);
    if (pipesTable) {
      await this.ensureColumn(pipesTable, 'protectedBranches', { type: DataTypes.JSON });
      await this.ensureColumn(pipesTable, 'qaInstanceId', { type: DataTypes.BIGINT });
      await this.ensureColumn(pipesTable, 'qaEndpointId', { type: DataTypes.BIGINT });
      await this.ensureColumn(pipesTable, 'qaStackId', { type: DataTypes.BIGINT });
      await this.ensureColumn(pipesTable, 'qaAppServices', { type: DataTypes.JSON });
      await this.ensureColumn(pipesTable, 'dbBackwardCompatible', {
        type: DataTypes.BOOLEAN,
        defaultValue: true,
      });
      await this.ensureColumn(pipesTable, 'promotionHalted', {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
      });
      await this.ensureColumn(pipesTable, 'promotionHaltReason', { type: DataTypes.TEXT });
      await this.ensureColumn(pipesTable, 'lastKnownGoodSnapshot', { type: DataTypes.JSON });
    }

    const runsTable = this.resolveTableName(CI_GATE_RUNS_COLLECTION);
    if (runsTable) {
      await this.ensureColumn(runsTable, 'buildRunId', { type: DataTypes.BIGINT });
      await this.ensureColumn(runsTable, 'operationId', { type: DataTypes.STRING(128) });
      await this.ensureColumn(runsTable, 'verdictReasonCode', { type: DataTypes.STRING(64) });
      await this.ensureColumn(runsTable, 'approvalState', {
        type: DataTypes.STRING(32),
        defaultValue: 'not_required',
      });
      await this.ensureColumn(runsTable, 'approvalRecord', { type: DataTypes.JSON });
      await this.ensureColumn(runsTable, 'deployOutcome', {
        type: DataTypes.STRING(32),
        defaultValue: 'not_applicable',
      });
      await this.ensureColumn(runsTable, 'rollbackRecord', { type: DataTypes.JSON });
      await this.ensureColumn(runsTable, 'gitFeedbackSyncState', { type: DataTypes.STRING(32) });
    }
  }
}
