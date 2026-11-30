// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import React from 'react';
import DatabasePlusPage from '../client-v2/pages/DatabasePlusPage';

const PAGINATION_ACL_SNIPPET = 'pm.plugin-database-plus-manager';

export class PluginDatabasePlusManagerClient extends Plugin {
  async load() {
    this.app.pluginSettingsManager.add('plugin-database-plus-manager', {
      icon: 'DatabaseOutlined',
      title: this.t('Database Plus Manager'),
      aclSnippet: PAGINATION_ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add('plugin-database-plus-manager.index', {
      title: this.t('Database Plus'),
      Component: () => <DatabasePlusPage />,
      aclSnippet: PAGINATION_ACL_SNIPPET,
    });
  }
}

export default PluginDatabasePlusManagerClient;
