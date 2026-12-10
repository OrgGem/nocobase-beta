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
import {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_RUNS_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';

export default class HardenTestManagerV060Migration extends Migration {
  async up() {
    const qi = this.db.sequelize.getQueryInterface();
    const prefix = (this.db.options as { tablePrefix?: string }).tablePrefix || '';

    const ensureColumns = async (
      collectionName: string,
      specs: Array<{ name: string; definition: Parameters<typeof qi.addColumn>[2] }>,
    ) => {
      const tableName = `${prefix}${collectionName}`;
      const exists = await qi.tableExists(tableName).catch(() => false);
      if (!exists) return;
      const desc = await qi.describeTable(tableName);
      for (const col of specs) {
        if (!desc[col.name]) {
          await qi.addColumn(tableName, col.name, col.definition);
        }
      }
    };

    await ensureColumns(TEST_TENANTS_COLLECTION, [
      { name: 'externalStoreVerified', definition: { type: DataTypes.BOOLEAN, defaultValue: false } },
      { name: 'qaInstanceId', definition: { type: DataTypes.BIGINT, allowNull: true } },
      { name: 'qaEndpointId', definition: { type: DataTypes.BIGINT, allowNull: true } },
      { name: 'qaStackId', definition: { type: DataTypes.BIGINT, allowNull: true } },
      { name: 'qaAppServices', definition: { type: DataTypes.JSON, allowNull: true } },
    ]);

    await ensureColumns(TEST_CASES_COLLECTION, [
      { name: 'requiredLayers', definition: { type: DataTypes.JSON, allowNull: true } },
      { name: 'autoDiscovered', definition: { type: DataTypes.BOOLEAN, defaultValue: false } },
    ]);

    await ensureColumns(TEST_RUNS_COLLECTION, [
      { name: 'verdictReasonCode', definition: { type: DataTypes.STRING(64), allowNull: true } },
      { name: 'materializedAt', definition: { type: DataTypes.DATE, allowNull: true } },
      { name: 'pendingRunSpec', definition: { type: DataTypes.JSON, allowNull: true } },
      { name: 'frozenManifest', definition: { type: DataTypes.JSON, allowNull: true } },
      { name: 'ingestReceipts', definition: { type: DataTypes.JSON, allowNull: true } },
    ]);

    await ensureColumns(TEST_CASE_RESULTS_COLLECTION, [
      { name: 'groupId', definition: { type: DataTypes.STRING(128), allowNull: true } },
      { name: 'attempt', definition: { type: DataTypes.INTEGER, defaultValue: 1 } },
      { name: 'reportId', definition: { type: DataTypes.STRING(128), allowNull: true } },
      { name: 'previousAttempts', definition: { type: DataTypes.JSON, allowNull: true } },
    ]);
  }
}
