// SPDX-License-Identifier: Apache-2.0

import { Migration } from '@nocobase/server';
import { DataTypes } from 'sequelize';

export default class AddSubtreeWorkflowFieldsMigration extends Migration {
  on = 'afterLoad';

  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface();
    const tablePrefix = (this.db.options as { tablePrefix?: string } | undefined)?.tablePrefix || '';

    const configsTable = `${tablePrefix}gitSubtreeConfigs`;
    const configsInfo = await queryInterface.describeTable(configsTable).catch(() => null);
    if (configsInfo) {
      if (!configsInfo.approvalMode) {
        await queryInterface.addColumn(configsTable, 'approvalMode', {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'none',
        });
      }
      if (!configsInfo.approverIds) {
        await queryInterface.addColumn(configsTable, 'approverIds', {
          type: DataTypes.JSON,
          allowNull: true,
        });
      }
    }

    const runsTable = `${tablePrefix}gitSubtreeRuns`;
    const runsInfo = await queryInterface.describeTable(runsTable).catch(() => null);
    if (runsInfo) {
      const additions: Array<[string, Parameters<typeof queryInterface.addColumn>[2]]> = [
        ['push', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }],
        ['expectedTargetSha', { type: DataTypes.STRING, allowNull: true }],
        ['candidateAfterSha', { type: DataTypes.STRING, allowNull: true }],
        ['relationship', { type: DataTypes.STRING, allowNull: true }],
        ['approvalRequired', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }],
        ['approverIds', { type: DataTypes.JSON, allowNull: true }],
        ['approvedById', { type: DataTypes.BIGINT, allowNull: true }],
        ['approvedAt', { type: DataTypes.DATE, allowNull: true }],
        ['workflowId', { type: DataTypes.BIGINT, allowNull: true }],
        ['workflowKey', { type: DataTypes.STRING, allowNull: true }],
        ['executionId', { type: DataTypes.BIGINT, allowNull: true }],
        ['prepareJobId', { type: DataTypes.BIGINT, allowNull: true }],
        ['publishJobId', { type: DataTypes.BIGINT, allowNull: true }],
      ];

      for (const [columnName, definition] of additions) {
        if (!runsInfo[columnName]) {
          await queryInterface.addColumn(runsTable, columnName, definition);
        }
      }

      if (runsInfo.startedAt && runsInfo.startedAt.allowNull === false) {
        await queryInterface.changeColumn(runsTable, 'startedAt', {
          type: DataTypes.DATE,
          allowNull: true,
        });
      }
    }
  }
}
