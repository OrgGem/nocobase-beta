/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';

export default class ChangeOtherJsonToTextMigration extends Migration {
  async up() {
    const queryInterface = (this as any).db.sequelize.getQueryInterface();
    const dialect = (this as any).db.sequelize.getDialect();
    const fieldRepo = (this as any).db.getRepository('fields');

    const tablePrefix = (this as any).db.options.tablePrefix || '';

    // 1. skillWorkerConfigs
    const workerTableName = `${tablePrefix}skillWorkerConfigs`;
    try {
      if (await queryInterface.tableExists(workerTableName)) {
        const tableDesc = await queryInterface.describeTable(workerTableName);
        const columns = ['packageWhitelist', 'customPackages'];

        for (const col of columns) {
          if (tableDesc[col]) {
            if (dialect === 'postgres') {
              await (this as any).db.sequelize.query(
                `ALTER TABLE "${workerTableName}" ALTER COLUMN "${col}" TYPE text USING "${col}"::text;`,
              );
            } else {
              await queryInterface.changeColumn(workerTableName, col, { type: 'TEXT' });
            }
            const fieldMeta = await fieldRepo.findOne({ filter: { name: col, collectionName: 'skillWorkerConfigs' } });
            if (fieldMeta) await fieldRepo.update({ filterByTk: fieldMeta.get('id'), values: { type: 'text' } });
            (this as any).app.logger.info(`[skill-hub] Changed ${col} in skillWorkerConfigs to text`);
          }
        }
      }
    } catch (e) {
      (this as any).app.logger.warn(
        `[skill-hub] Failed to migrate skillWorkerConfigs: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // 2. skillExecutions
    const execTableName = `${tablePrefix}skillExecutions`;
    try {
      if (await queryInterface.tableExists(execTableName)) {
        const tableDesc = await queryInterface.describeTable(execTableName);
        const col = 'outputFiles';

        if (tableDesc[col]) {
          if (dialect === 'postgres') {
            await (this as any).db.sequelize.query(
              `ALTER TABLE "${execTableName}" ALTER COLUMN "${col}" TYPE text USING "${col}"::text;`,
            );
          } else {
            await queryInterface.changeColumn(execTableName, col, { type: 'TEXT' });
          }
          const fieldMeta = await fieldRepo.findOne({ filter: { name: col, collectionName: 'skillExecutions' } });
          if (fieldMeta) await fieldRepo.update({ filterByTk: fieldMeta.get('id'), values: { type: 'text' } });
          (this as any).app.logger.info(`[skill-hub] Changed ${col} in skillExecutions to text`);
        }
      }
    } catch (e) {
      (this as any).app.logger.warn(
        `[skill-hub] Failed to migrate skillExecutions: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
