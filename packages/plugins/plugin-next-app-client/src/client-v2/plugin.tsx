// SPDX-License-Identifier: Apache-2.0

import { Application, Plugin } from '@nocobase/client-v2';
import type PluginACLClient from '@nocobase/plugin-acl/client-v2';
import { NEXT_APP_ACL_SNIPPET } from '../shared/nextApp';
import { NextAppLegacyRedirect } from './NextAppLegacyRedirect';

/**
 * Each app is a `uiLayouts` record, so the UI layout plugin registers its routes and renders it with the desktop (or
 * mobile) client. This plugin only adds the pages that manage apps and their route permissions.
 */
export class PluginNextAppClientClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.router.add('next-app-legacy-redirect', {
      path: '/next-app/*',
      Component: NextAppLegacyRedirect,
      authCheck: true,
    });
    this.pluginSettingsManager.addMenuItem({
      key: 'next-apps',
      title: this.t('Next apps'),
      icon: 'AppstoreOutlined',
      aclSnippet: NEXT_APP_ACL_SNIPPET,
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'next-apps',
      key: 'index',
      title: this.t('Next apps'),
      aclSnippet: NEXT_APP_ACL_SNIPPET,
      componentLoader: () => import('./NextAppSettings'),
    });
    this.app.pm.get<PluginACLClient>('acl')?.settingsUI.addPermissionsTab({
      key: 'next-app-routes',
      label: String(this.t('App routes')),
      sort: 26,
      componentLoader: () => import('./NextAppPermissionsTab'),
    });
  }
}

export default PluginNextAppClientClient;
