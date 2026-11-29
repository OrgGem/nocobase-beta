/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';

export default class AddInteractionSchemaMigration extends Migration {
  async up() {
    const queryInterface = (this as any).db.sequelize.getQueryInterface();
    const tableName = `${(this as any).db.options.tablePrefix || ''}skillDefinitions`;

    try {
      const tableExists = await queryInterface.tableExists(tableName);
      if (!tableExists) return;

      const tableDesc = await queryInterface.describeTable(tableName);
      const fieldRepo = (this as any).db.getRepository('fields');
      const collectionName = 'skillDefinitions';

      const fieldMeta = await fieldRepo.findOne({
        filter: { name: 'interactionSchema', collectionName },
      });

      if (!fieldMeta && tableDesc.interactionSchema) {
        await fieldRepo.create({
          values: {
            name: 'interactionSchema',
            type: 'text',
            collectionName,
            interface: 'textarea',
          },
        });
        (this as any).app.logger.info(
          '[skill-hub] Restored NocoBase metadata for preexisting column interactionSchema',
        );
      }
    } catch (error) {
      (this as any).app.logger.error(
        `[skill-hub] Failed to check interactionSchema field: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
