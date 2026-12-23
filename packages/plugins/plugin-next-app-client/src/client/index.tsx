// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { NextAppModernRedirect } from './NextAppModernRedirect';

/**
 * Apps only exist in the modern client. This legacy entry must still ship: the legacy client loads the entry of every
 * enabled plugin at once and fails to start when one is missing. It forwards old app URLs.
 */
export class PluginNextAppClient extends Plugin {
  async load() {
    this.app.router.add('next-app-hub-redirect', { path: '/hub/*', Component: NextAppModernRedirect });
    this.app.router.add('next-app-legacy-redirect', { path: '/next-app/*', Component: NextAppModernRedirect });
  }
}

export default PluginNextAppClient;
