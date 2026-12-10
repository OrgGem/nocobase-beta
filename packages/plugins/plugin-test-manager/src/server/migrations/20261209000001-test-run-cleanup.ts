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
import { TEST_RUNS_COLLECTION } from '../../shared/constants';

export default class TestRunCleanup extends Migration {
  on = 'afterLoad';

  async up() {
    const table = this.db.getModel(TEST_RUNS_COLLECTION).getTableName();
    const query = this.db.sequelize.getQueryInterface();
    const columns = await query.describeTable(table);
    if (!columns.cleanupPending) {
      await query.addColumn(table, 'cleanupPending', { type: DataTypes.BOOLEAN, defaultValue: false });
    }
  }
}
