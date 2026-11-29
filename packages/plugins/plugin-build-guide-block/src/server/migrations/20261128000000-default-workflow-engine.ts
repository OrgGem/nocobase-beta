/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Migration } from '@nocobase/server';
import { DataTypes, Op } from '@nocobase/database';

export default class DefaultWorkflowEngine extends Migration {
  on = 'afterLoad';

  async up() {
    const collection = this.db.getCollection('aiBuildGuideSpaces');
    if (!collection) return;
    const query = this.db.sequelize.getQueryInterface();
    await this.db.sequelize.transaction(async (transaction) => {
      await query.changeColumn(
        collection.getTableNameWithSchema(),
        'engine',
        { type: DataTypes.STRING, defaultValue: 'workflow' },
        { transaction },
      );
      // Existing runs keep their own engine and ownership; only future builds switch to Workflow.
      await collection.model.update(
        { engine: 'workflow' },
        { where: { [Op.or]: [{ engine: 'legacy' }, { engine: null }] }, transaction },
      );
    });
  }
}
