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

/**
 * Migration 5: add captured request/response headers and searchable metadata
 * indexes to `apiRequestLogs` for header & metadata lookup filtering.
 */
export default class extends Migration {
  on = 'afterLoad';

  async up() {
    const collection = this.app.db.getCollection('apiRequestLogs');
    if (!collection) return;
    const tableName = collection.model.tableName;
    const qi = this.app.db.sequelize.getQueryInterface();

    try {
      const table = (await qi.describeTable(tableName)) as Record<string, unknown>;
      const columnsToAdd: Array<[string, Record<string, unknown>]> = [
        ['requestHeaders', { type: DataTypes.JSON, allowNull: true }],
        ['responseHeaders', { type: DataTypes.JSON, allowNull: true }],
        ['headersSearchText', { type: DataTypes.TEXT, allowNull: true }],
      ];

      for (const [colName, spec] of columnsToAdd) {
        if (!table[colName]) {
          await qi.addColumn(tableName, colName, spec);
        }
      }

      const indexColumns = ['routeName', 'direction', 'method', 'partnerId', 'httpStatus'];
      for (const col of indexColumns) {
        if (!table[col]) continue;
        try {
          await qi.addIndex(tableName, [col]);
        } catch {
          // Index may already exist via collection sync; safe to ignore.
        }
      }
    } catch (error) {
      this.app.logger?.warn?.(
        `[api-manager] apiRequestLogs metadata migration skipped or deferred to collection sync: ${
          (error as Error).message
        }`,
      );
    }
  }
}
