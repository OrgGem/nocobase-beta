/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClusterManagerLayout } from '../ClusterManagerLayout';
import PluginClusterManagerClientV1 from '../index';
import PluginClusterManagerClientV2 from '../../client-v2/plugin';

vi.mock('@nocobase/client', () => ({ Plugin: class {}, useApp: vi.fn() }));
vi.mock('@nocobase/client-v2', () => ({
  Plugin: class {},
  useApp: () => ({
    apiClient: { request: vi.fn().mockResolvedValue({ data: { data: [] } }) },
    i18n: { t: (key: string) => key },
  }),
}));
vi.mock('../utils/clientSafeCache', () => ({ setupClientSafeCache: vi.fn() }));
vi.mock('../utils/requestDedupInterceptor', () => ({ setupRequestDedupAndCache: vi.fn() }));
vi.mock('../../client-v2/utils/clientSafeCache', () => ({ setupClientSafeCache: vi.fn() }));
vi.mock('../../client-v2/utils/requestDedupInterceptor', () => ({ setupRequestDedupAndCache: vi.fn() }));
vi.mock('../ClusterNodes', () => ({ ClusterNodes: () => <div>NODES_PANEL</div> }));
vi.mock('../PluginOperations', () => ({ PluginOperations: () => <div>PLUGINS_PANEL</div> }));
vi.mock('../Doctor', () => ({ Doctor: () => <div>DOCTOR_PANEL</div> }));
vi.mock('../CacheMonitor', () => ({ CacheMonitor: () => <div>RUNTIME_PANEL</div> }));
vi.mock('../JobsAndTasksView', () => ({ JobsAndTasksView: () => <div>JOBS_PANEL</div> }));
vi.mock('../PackageInstaller', () => ({ PackageInstaller: () => <div>PACKAGES_PANEL</div> }));

describe('ClusterManagerLayout & Infrastructure settings registration', () => {
  it('registers under shared infrastructure menu in both v1 and v2 runtimes', async () => {
    const add = vi.fn();
    const getSetting = vi.fn().mockReturnValue(undefined);
    const routerAddV1 = vi.fn();
    const v1 = Object.create(PluginClusterManagerClientV1.prototype) as PluginClusterManagerClientV1;
    Object.assign(v1, {
      options: { name: 'plugin-cluster-manager' },
      t: (key: string) => key,
      app: { apiClient: {}, pluginSettingsManager: { add, getSetting }, router: { add: routerAddV1 } },
    });
    await v1.load();

    expect(add).toHaveBeenCalledWith(
      'infrastructure',
      expect.objectContaining({ title: 'Infrastructure', icon: 'ClusterOutlined', skipAclConfigure: true }),
    );
    expect(add).toHaveBeenCalledWith(
      'infrastructure.cluster',
      expect.objectContaining({ title: 'Cluster', sort: 10, aclSnippet: 'pm.plugin-cluster-manager' }),
    );
    expect(routerAddV1).toHaveBeenCalledWith(
      'admin.legacy-settings-cluster-sub',
      expect.objectContaining({ path: '/admin/settings/plugin-cluster-manager/*' }),
    );

    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const setPluginSettingsLink = vi.fn();
    const routerAdd = vi.fn();
    const v2 = Object.create(PluginClusterManagerClientV2.prototype) as PluginClusterManagerClientV2;
    Object.assign(v2, {
      options: { name: 'plugin-cluster-manager' },
      t: (key: string) => key,
      app: { apiClient: {}, eventBus: {} },
      pluginSettingsManager: { has: () => false, addMenuItem, addPageTabItem, setPluginSettingsLink },
      router: { add: routerAdd },
    });
    await v2.load();

    expect(addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'infrastructure', title: 'Infrastructure', showTabs: true }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({
        menuKey: 'infrastructure',
        key: 'cluster',
        title: 'Cluster',
        sort: 10,
        aclSnippet: 'pm.plugin-cluster-manager',
      }),
    );
    expect(setPluginSettingsLink).toHaveBeenCalledWith('plugin-cluster-manager', 'infrastructure.cluster');
    expect(routerAdd).toHaveBeenCalledWith(
      'admin.legacy-settings-cluster',
      expect.objectContaining({ path: '/admin/settings/plugin-cluster-manager' }),
    );
    expect(routerAdd).toHaveBeenCalledWith(
      'admin.legacy-settings-cluster-sub',
      expect.objectContaining({ path: '/admin/settings/plugin-cluster-manager/*' }),
    );
  });

  it('renders the 6 streamlined sub-tabs and respects ?sub=packages deep link', () => {
    window.history.replaceState(null, '', '/admin/settings/infrastructure/cluster?sub=packages');
    render(<ClusterManagerLayout />);

    expect(screen.getByRole('tab', { name: 'Nodes' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Plugins' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Doctor' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Redis & Runtime' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Jobs & Tasks' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Packages' })).toBeTruthy();
    expect(screen.getByText('PACKAGES_PANEL')).toBeTruthy();
  });
});
