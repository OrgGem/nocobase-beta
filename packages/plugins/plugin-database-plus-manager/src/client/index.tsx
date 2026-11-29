// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { Spin } from 'antd';
import React from 'react';

const PAGINATION_ACL_SNIPPET = 'pm.plugin-database-plus-manager';

const DatabasePlusPage = React.lazy(() => import('../client-v2/pages/DatabasePlusPage'));

export class PluginDatabasePlusManagerClient extends Plugin {
  async load() {
    this.app.pluginSettingsManager.add('plugin-database-plus-manager', {
      icon: 'DatabaseOutlined',
      title: this.t('Database Plus Manager'),
      aclSnippet: PAGINATION_ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add('plugin-database-plus-manager.index', {
      title: this.t('Database Plus'),
      Component: () => (
        <React.Suspense
          fallback={
            <div style={{ padding: 40, textAlign: 'center' }}>
              <Spin />
            </div>
          }
        >
          <DatabasePlusPage />
        </React.Suspense>
      ),
      aclSnippet: PAGINATION_ACL_SNIPPET,
    });
  }
}

export default PluginDatabasePlusManagerClient;
