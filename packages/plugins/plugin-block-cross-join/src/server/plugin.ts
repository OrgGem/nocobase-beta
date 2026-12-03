// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import { crossJoinQuery } from './actions/cross-join-query';

import path from 'path';

export class PluginBlockCrossJoinServer extends Plugin {
  readonly hotReloadMeta = {
    supported: true as const,
  };

  async beforeLoad() {
    if (!this.options?.hotReloading) {
      await this.db.import({ directory: path.resolve(__dirname, 'collections') });
    }
  }

  async load() {
    this.app.resourcer.define({
      name: 'crossJoin',
      actions: {
        query: crossJoinQuery,
      },
    });

    this.app.acl.allow('crossJoin', 'query', 'loggedIn');
    // This action accepts join configuration, not the SQL query schema used by the generic query guard.
    // crossJoinQuery resolves collection, row and field permissions for every source itself.
    if (!this.options?.hotReloading) {
      this.app.resourcer.registerPreActionHandler('crossJoin:query', async (_ctx, next) => {
        await next();
      });
    }
    this.app.acl.registerSnippet({
      name: 'ui.crossJoin',
      actions: ['crossJoin:*'],
    });
  }

  async beforeHotReload() {}
}

export default PluginBlockCrossJoinServer;
