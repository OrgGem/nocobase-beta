// SPDX-License-Identifier: Apache-2.0

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';

export default class AlignCloneTaskSchemaMigration extends Migration {
  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface();
    const tablePrefix = (this.db.options as { tablePrefix?: string }).tablePrefix || '';
    const tasksTable = `${tablePrefix}clone_tasks`;
    const taskTablesTable = `${tablePrefix}clone_task_tables`;

    if (await queryInterface.tableExists(tasksTable)) {
      const tasksDesc = await queryInterface.describeTable(tasksTable);
      if (!tasksDesc.chunk_size) {
        await queryInterface.addColumn(tasksTable, 'chunk_size', {
          type: DataTypes.INTEGER,
          allowNull: true,
          defaultValue: 1000,
        });
      }
    }

    if (await queryInterface.tableExists(taskTablesTable)) {
      const tablesDesc = await queryInterface.describeTable(taskTablesTable);
      if (!tablesDesc.task_id) {
        await queryInterface.addColumn(taskTablesTable, 'task_id', {
          type: DataTypes.BIGINT,
          allowNull: true,
        });
        if (tablesDesc.taskId) {
          const quotedTable = queryInterface.quoteIdentifier(taskTablesTable);
          const quotedNewCol = queryInterface.quoteIdentifier('task_id');
          const quotedLegacyCol = queryInterface.quoteIdentifier('taskId');
          await this.db.sequelize.query(
            `UPDATE ${quotedTable} SET ${quotedNewCol} = ${quotedLegacyCol} WHERE ${quotedNewCol} IS NULL`,
          );
        }
      }
    }
  }
}
