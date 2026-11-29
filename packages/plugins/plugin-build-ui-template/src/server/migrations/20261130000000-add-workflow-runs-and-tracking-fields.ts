// SPDX-License-Identifier: Apache-2.0

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';
import { BUILD_UI_TEMPLATE_RUNS_COLLECTION, BUILD_UI_TEMPLATE_SPACES_COLLECTION } from '../../shared/constants';

export default class AddWorkflowRunsAndTrackingFieldsMigration extends Migration {
  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface();
    const spacesCollection = this.db.getCollection(BUILD_UI_TEMPLATE_SPACES_COLLECTION);

    if (spacesCollection) {
      const spacesTable = spacesCollection.getTableNameWithSchema();
      let existingColumns: Record<string, unknown> | null = null;
      try {
        existingColumns = (await queryInterface.describeTable(spacesTable)) as Record<string, unknown>;
      } catch {
        existingColumns = null;
      }

      if (existingColumns) {
        const rawAttributes = spacesCollection.model.rawAttributes as unknown as Record<
          string,
          { field?: string } | undefined
        >;
        for (const attrName of ['workflowId', 'executionId'] as const) {
          const columnName = rawAttributes[attrName]?.field || attrName;
          if (!existingColumns[columnName]) {
            await queryInterface.addColumn(spacesTable, columnName, {
              type: DataTypes.BIGINT,
              allowNull: true,
            });
          }
        }
      }
    }

    const runsCollection = this.db.getCollection(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
    if (runsCollection) {
      await runsCollection.sync();
    }
  }
}
