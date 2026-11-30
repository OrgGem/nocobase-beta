// SPDX-License-Identifier: Apache-2.0

import { Migration } from '@nocobase/server';
import { DataTypes } from 'sequelize';

export default class AddReviewFlowWorkflowOptionsMigration extends Migration {
  on = 'afterLoad';

  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface();
    const tablePrefix = (this.db.options as { tablePrefix?: string } | undefined)?.tablePrefix || '';

    const flowsTable = `${tablePrefix}gitReviewFlows`;
    const flowsInfo = await queryInterface.describeTable(flowsTable).catch(() => null);
    if (!flowsInfo) return;

    if (!flowsInfo.template) {
      await queryInterface.addColumn(flowsTable, 'template', {
        type: DataTypes.STRING,
        allowNull: true,
      });
    }

    if (!flowsInfo.approverIds) {
      await queryInterface.addColumn(flowsTable, 'approverIds', {
        type: DataTypes.JSON,
        allowNull: true,
      });
    }
  }
}
