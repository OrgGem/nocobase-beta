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
import { CI_GATE_RUNS_COLLECTION } from '../../shared/constants';

export default class ReleaseEvidence extends Migration {
  on = 'afterLoad';

  async up() {
    const table = this.db.getModel(CI_GATE_RUNS_COLLECTION).getTableName();
    const query = this.db.sequelize.getQueryInterface();
    const columns = await query.describeTable(table);
    // Old runs have no evidence of a protected merge. Leave them unverified.
    for (const name of ['deliveryKey', 'releaseConfigHash']) {
      if (!columns[name]) await query.addColumn(table, name, { type: DataTypes.STRING(64), allowNull: true });
    }
    if (!columns.promotionStartedAt) {
      await query.addColumn(table, 'promotionStartedAt', { type: DataTypes.DATE, allowNull: true });
    }
  }
}
