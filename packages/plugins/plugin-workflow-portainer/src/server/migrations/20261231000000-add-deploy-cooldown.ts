// SPDX-License-Identifier: Apache-2.0

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';
import { DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC, PORTAINER_GIT_PIPELINES_COLLECTION } from '../../shared/constants';

export default class AddDeployCooldown extends Migration {
  on = 'afterLoad';

  async up() {
    const pipelines = this.db.getCollection(PORTAINER_GIT_PIPELINES_COLLECTION);
    const table = pipelines.getTableNameWithSchema();
    const query = this.queryInterface;
    if (!(await query.tableExists(table))) return;

    const columns = await query.describeTable(table);
    const wait = pipelines.getField('deployWaitCooldown').columnName();
    const buffer = pipelines.getField('deployCooldownBufferSec').columnName();
    if (!columns[wait]) {
      await query.addColumn(table, wait, { type: DataTypes.BOOLEAN, defaultValue: true });
    }
    if (!columns[buffer]) {
      await query.addColumn(table, buffer, {
        type: DataTypes.INTEGER,
        defaultValue: DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC,
      });
    }
  }
}
