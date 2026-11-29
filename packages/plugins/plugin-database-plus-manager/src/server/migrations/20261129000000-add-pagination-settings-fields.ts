// SPDX-License-Identifier: Apache-2.0

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';

interface QueryInterfaceLike {
  showAllTables: () => Promise<Array<string | { tableName?: string }>>;
  describeTable: (tableName: string) => Promise<Record<string, unknown>>;
  addColumn: (tableName: string, key: string, attribute: Record<string, unknown>) => Promise<unknown>;
}

export default class AddPaginationSettingsFieldsMigration extends Migration {
  async up() {
    const queryInterface = this.db.sequelize.getQueryInterface() as unknown as QueryInterfaceLike;
    const prefix = this.db.options?.tablePrefix || '';
    const collection = this.db.getCollection('databasePlusManagerSettings');
    const tableName = collection ? collection.tableName() : `${prefix}databasePlusManagerSettings`;

    const allTables = await queryInterface.showAllTables();
    const exists = allTables.some((entry) =>
      typeof entry === 'string' ? entry === tableName : entry?.tableName === tableName,
    );
    if (!exists) return;

    const description = await queryInterface.describeTable(tableName);
    if (!('defaultLimit' in description)) {
      await queryInterface.addColumn(tableName, 'defaultLimit', {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: 50,
      });
    }
    if (!('collectionModes' in description)) {
      await queryInterface.addColumn(tableName, 'collectionModes', {
        type: DataTypes.JSON,
        allowNull: true,
        defaultValue: {},
      });
    }
  }
}
