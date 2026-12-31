// SPDX-License-Identifier: Apache-2.0

import { mockDatabase } from '@nocobase/database';
import { expect, it } from 'vitest';
import { PORTAINER_GIT_PIPELINES_COLLECTION } from '../../shared/constants';
import AddDeployCooldown from '../migrations/20261231000000-add-deploy-cooldown';

it('adds cooldown defaults to existing pipelines and preserves custom values on a second upgrade', async () => {
  const db = mockDatabase({ tablePrefix: 'pt079_', underscored: true });
  try {
    const pipelines = db.collection({
      name: PORTAINER_GIT_PIPELINES_COLLECTION,
      fields: [{ name: 'name', type: 'string' }],
    });
    await db.sync({ force: true });
    const pipeline = await pipelines.model.create({ name: 'Existing' });
    pipelines.setField('deployWaitCooldown', { type: 'boolean' });
    pipelines.setField('deployCooldownBufferSec', { type: 'integer' });
    const migration = new AddDeployCooldown({
      db,
      sequelize: db.sequelize,
      queryInterface: db.sequelize.getQueryInterface(),
    });
    await migration.up();
    expect((await pipeline.reload()).get()).toMatchObject({
      name: 'Existing',
      deployWaitCooldown: true,
      deployCooldownBufferSec: 2,
    });
    await pipeline.update({ deployWaitCooldown: false, deployCooldownBufferSec: 0 });
    await migration.up();
    expect((await pipeline.reload()).get()).toMatchObject({ deployWaitCooldown: false, deployCooldownBufferSec: 0 });
  } finally {
    await db.close();
  }
});
