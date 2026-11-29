// SPDX-License-Identifier: Apache-2.0
import { Migration } from '@nocobase/server';

export default class RetireDuApiKeys extends Migration {
  pluginVersion = '<2.1.1';
  on = 'afterSync' as const;

  async up() {
    const repository = this.db.getRepository('doc_understanding_api_keys');
    await this.db.sequelize.transaction(async (transaction) => {
      const rows = await repository.find({ transaction });
      for (const row of rows) {
        await repository.update({
          filterByTk: row.get('id'),
          transaction,
          values: {
            legacyStatus: row.get('legacyStatus') || row.get('status'),
            status: 'revoked',
          },
        });
      }
    });
  }
}
