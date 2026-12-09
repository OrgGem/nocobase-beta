// SPDX-License-Identifier: Apache-2.0
import { Migration } from '@nocobase/server';
import operations from '../collections/operations';

export default class OperationIdempotency extends Migration {
  pluginVersion = '<2.1.4';
  on = 'beforeLoad' as const;

  async up() {
    const existing = this.db.getCollection(operations.name);
    const collection = existing || this.db.collection(operations);
    try {
      if (!(await collection.existsInDb())) return;
      const table = collection.getTableNameWithSchema();
      const column = (name: string) => this.db.quoteIdentifier(collection.model.rawAttributes[name].field || name);
      await this.sequelize.transaction(async (transaction) => {
        // Keep every historical operation, but let only the earliest row own a previously duplicated key.
        const [duplicates] = await this.sequelize.query(
          `SELECT ${column('tenantId')} AS tenant, ${column('idempotencyKey')} AS token, MIN(${column('id')}) AS keeper
           FROM ${collection.quotedTableName()} WHERE ${column('idempotencyKey')} IS NOT NULL
           GROUP BY ${column('tenantId')}, ${column('idempotencyKey')} HAVING COUNT(*) > 1`,
          { transaction },
        );
        for (const row of duplicates as Array<{ tenant: string; token: string; keeper: number | string }>) {
          await this.sequelize.query(
            `UPDATE ${collection.quotedTableName()} SET ${column('idempotencyKey')} = NULL
             WHERE ${column('tenantId')} = :tenant AND ${column('idempotencyKey')} = :token AND ${column(
               'id',
             )} <> :keeper`,
            { replacements: row, transaction },
          );
        }
        const indexes = (await this.queryInterface.showIndex(table, { transaction })) as Array<{ name: string }>;
        if (!indexes.some((index) => index.name === 'du_operations_tenant_idempotency_unique')) {
          await this.queryInterface.addIndex(
            table,
            ['tenantId', 'idempotencyKey'].map((name) => collection.getField(name).columnName()),
            {
              name: 'du_operations_tenant_idempotency_unique',
              unique: true,
              transaction,
            },
          );
        }
      });
    } finally {
      if (!existing) this.db.removeCollection(operations.name);
    }
  }
}
