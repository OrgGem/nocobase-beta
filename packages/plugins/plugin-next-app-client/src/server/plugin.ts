// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import { resolve } from 'path';
import { registerNextApps } from './nextApps';

export class PluginNextAppServer extends Plugin {
  async load() {
    // The 1.x collections are still defined so their data survives for a manual migration. Nothing serves or writes it.
    await this.db.import({ directory: resolve(__dirname, 'collections') });
    registerNextApps(this.app);
  }
}

export default PluginNextAppServer;
