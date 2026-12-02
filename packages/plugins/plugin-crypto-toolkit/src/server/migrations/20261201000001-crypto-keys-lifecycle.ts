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
import { generateKeyId } from '../services/key-lifecycle';

/**
 * Adds Crypto-Agility & Key Lifecycle fields to `cryptoKeys` and backfills
 * deterministic metadata (`kid`, `keyGroup`, `version`, `lifecycleState`,
 * `encryptionCount`, `secretBackend`) on pre-existing key rows.
 */
export default class extends Migration {
  on = 'afterLoad';

  async up() {
    const collection = this.app.db.getCollection('cryptoKeys');
    if (!collection) return;
    const tableName = collection.model.tableName;
    const qi = this.app.db.sequelize.getQueryInterface();

    try {
      const table = (await qi.describeTable(tableName)) as Record<string, unknown>;
      const columnsToAdd: Array<[string, Record<string, unknown>]> = [
        ['kid', { type: DataTypes.STRING, allowNull: true }],
        ['keyGroup', { type: DataTypes.STRING, allowNull: true }],
        ['version', { type: DataTypes.INTEGER, allowNull: true, defaultValue: 1 }],
        ['lifecycleState', { type: DataTypes.STRING, allowNull: true, defaultValue: 'active' }],
        ['secretBackend', { type: DataTypes.STRING, allowNull: true, defaultValue: 'nocobase-env' }],
        ['vaultSecretKey', { type: DataTypes.STRING, allowNull: true }],
        ['expiresAt', { type: DataTypes.DATE, allowNull: true }],
        ['encryptionCount', { type: DataTypes.BIGINT, allowNull: true, defaultValue: 0 }],
      ];

      for (const [colName, spec] of columnsToAdd) {
        if (!table[colName]) {
          await qi.addColumn(tableName, colName, spec);
        }
      }

      await qi.addIndex(tableName, ['kid'], { unique: true }).catch(() => undefined);
      await qi.addIndex(tableName, ['keyGroup', 'lifecycleState']).catch(() => undefined);

      const repo = this.app.db.getRepository('cryptoKeys');
      const rows = await repo.find({});
      for (const row of rows) {
        const updates: Record<string, unknown> = {};
        if (!row.get('kid')) updates.kid = generateKeyId('ktk');
        if (!row.get('keyGroup')) updates.keyGroup = String(row.get('name') ?? '');
        if (row.get('version') == null) updates.version = 1;
        if (!row.get('lifecycleState')) updates.lifecycleState = 'active';
        if (!row.get('secretBackend')) updates.secretBackend = 'nocobase-env';
        if (row.get('encryptionCount') == null) updates.encryptionCount = 0;
        if (Object.keys(updates).length > 0) {
          await repo.update({ filterByTk: row.get('id') as number, values: updates });
        }
      }
    } catch (error) {
      this.app.logger?.warn?.(
        `[crypto-toolkit] lifecycle migration skipped or deferred to collection sync: ${(error as Error).message}`,
      );
    }
  }
}
