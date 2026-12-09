/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';
import { DataTypes, QueryTypes } from 'sequelize';

interface DescribedIndex {
  name: string;
  unique?: boolean;
  primary?: boolean;
  fields?: Array<{ attribute?: string; name?: string }>;
}

export default class MultiConnectionPipelineMigration extends Migration {
  on = 'afterSync' as const;

  async up() {
    const logs = this.db.getCollection('vectorManagerLogs');
    if (logs && (await logs.existsInDb())) {
      const table = logs.getTableNameWithSchema();
      const cols = await this.queryInterface.describeTable(table);
      const connCol = logs.getField('connectionId')?.columnName() || 'connectionId';
      const envCol = logs.getField('environment')?.columnName() || 'environment';
      if (!cols[connCol]) {
        await this.queryInterface.addColumn(table, connCol, {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'default',
        });
      }
      if (!cols[envCol]) {
        await this.queryInterface.addColumn(table, envCol, {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'production',
        });
      }
    }

    const audits = this.db.getCollection('vectorManagerAudits');
    if (audits && (await audits.existsInDb())) {
      const table = audits.getTableNameWithSchema();
      const cols = await this.queryInterface.describeTable(table);
      const connCol = audits.getField('connectionId')?.columnName() || 'connectionId';
      if (!cols[connCol]) {
        await this.queryInterface.addColumn(table, connCol, {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'default',
        });
      }
    }

    const configs = this.db.getCollection('vectorManagerConfigs');
    if (configs && (await configs.existsInDb())) {
      const table = configs.getTableNameWithSchema();
      const cols = await this.queryInterface.describeTable(table);
      const connCol = configs.getField('connectionId')?.columnName() || 'connectionId';
      const revCol = configs.getField('revision')?.columnName() || 'revision';
      const modeCol = configs.getField('configMode')?.columnName() || 'configMode';
      const specCol = configs.getField('pipelineSpec')?.columnName() || 'pipelineSpec';

      if (!cols[connCol]) {
        await this.queryInterface.addColumn(table, connCol, {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'default',
        });
      }
      if (!cols[modeCol]) {
        await this.queryInterface.addColumn(table, modeCol, {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'raw',
        });
      }
      if (!cols[specCol]) {
        await this.queryInterface.addColumn(table, specCol, {
          type: DataTypes.JSON,
          allowNull: true,
        });
      }

      // Drop legacy 0.3.2 global single-column unique constraint/index on `revision` so each connection owns its own revision sequence.
      if (this.sequelize.getDialect() === 'postgres') {
        const rawTableName = typeof table === 'string' ? table : table.tableName;
        const rawSchema = typeof table === 'string' ? 'public' : table.schema || 'public';
        const constraints = (await this.sequelize.query(
          `SELECT c.conname AS name
           FROM pg_constraint c
           JOIN pg_class t ON c.conrelid = t.oid
           JOIN pg_namespace n ON t.relnamespace = n.oid
           WHERE c.contype = 'u'
             AND n.nspname = :schema
             AND t.relname = :table
             AND array_length(c.conkey, 1) = 1
             AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = c.conkey[1]) = :revCol`,
          {
            replacements: { schema: rawSchema, table: rawTableName, revCol },
            type: QueryTypes.SELECT,
          },
        )) as Array<{ name: string }>;
        for (const constraint of constraints) {
          await this.queryInterface.removeConstraint(table, constraint.name).catch(() => undefined);
        }
      }

      const indexes = (await this.queryInterface.showIndex(table)) as DescribedIndex[];
      for (const idx of indexes) {
        const fieldNames = (idx.fields || []).map((f) => f.attribute || f.name || '');
        if (idx.unique && !idx.primary && fieldNames.length === 1 && fieldNames[0] === revCol) {
          await this.queryInterface.removeIndex(table, idx.name).catch(() => undefined);
        }
      }

      const refreshed = (await this.queryInterface.showIndex(table)) as DescribedIndex[];
      const hasCompositeUnique = refreshed.some((idx) => {
        const fieldNames = (idx.fields || []).map((f) => f.attribute || f.name || '');
        return Boolean(idx.unique && fieldNames.length === 2 && fieldNames[0] === connCol && fieldNames[1] === revCol);
      });
      if (!hasCompositeUnique) {
        await this.queryInterface.addIndex(table, [connCol, revCol], {
          name: 'vm_configs_connection_revision_unique',
          unique: true,
        });
      }
    }

    // Backfill default connection from legacy `vectorManagerSettings(id='main')` if present.
    const settingsModel = this.db.getModel('vectorManagerSettings');
    const connectionsModel = this.db.getModel('vectorManagerConnections');
    if (settingsModel && connectionsModel) {
      const existingDefault = await connectionsModel.findByPk('default', { raw: true });
      const legacyMain = (await settingsModel.findByPk('main', { raw: true })) as Record<string, unknown> | null;
      if (!existingDefault && legacyMain) {
        const now = new Date();
        await connectionsModel.create({
          id: 'default',
          name: 'Default Vector Agent',
          environment: 'production',
          mode: 'direct',
          apiUrl: legacyMain.apiUrl ?? null,
          metricsUrl: legacyMain.metricsUrl ?? null,
          encryptedIngestToken: legacyMain.encryptedIngestToken ?? null,
          retentionDays: typeof legacyMain.retentionDays === 'number' ? legacyMain.retentionDays : 7,
          enabled: true,
          syncStatus: 'never',
          revision: typeof legacyMain.revision === 'number' ? legacyMain.revision : 0,
          updatedBy: typeof legacyMain.updatedBy === 'string' ? legacyMain.updatedBy : null,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  async down() {
    const configs = this.db.getCollection('vectorManagerConfigs');
    if (configs && (await configs.existsInDb())) {
      const table = configs.getTableNameWithSchema();
      await this.queryInterface.removeIndex(table, 'vm_configs_connection_revision_unique').catch(() => undefined);
    }
  }
}
