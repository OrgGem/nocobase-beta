// SPDX-License-Identifier: Apache-2.0

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';

export default class AddWorkflowTrackingFieldsMigration extends Migration {
  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface();
    const tablePrefix = (this.db.options as { tablePrefix?: string }).tablePrefix || '';
    const tasksTable = `${tablePrefix}clone_tasks`;

    if (await queryInterface.tableExists(tasksTable)) {
      const tasksDesc = await queryInterface.describeTable(tasksTable);
      for (const colName of ['workflow_id', 'execution_id', 'active_run_id']) {
        if (!tasksDesc[colName]) {
          await queryInterface.addColumn(tasksTable, colName, {
            type: DataTypes.BIGINT,
            allowNull: true,
          });
        }
      }
    }
  }
}
