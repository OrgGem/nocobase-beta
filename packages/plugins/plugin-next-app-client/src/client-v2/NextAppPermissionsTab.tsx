// SPDX-License-Identifier: Apache-2.0

import { useApp } from '@nocobase/client-v2';
import type { PermissionTabProps } from '@nocobase/plugin-acl/client-v2';
import { useRequest } from 'ahooks';
import { Alert, App, Button, Checkbox, Empty, Select, Space, Spin, Tree, type TreeDataNode } from 'antd';
import React, { useState } from 'react';
import { isNextAppUid } from '../shared/nextApp';
import { useT } from './locale';
import { getPermissionChanges, getRouteIds, toggleRoute, type AppRoute } from './permissions';

interface AppOption {
  uid: string;
  title: string;
}

function AppRoutePermissions({ roleName, appUid }: { roleName: string; appUid: string }) {
  const api = useApp().apiClient;
  const { message } = App.useApp();
  const t = useT();
  const [saving, setSaving] = useState(false);
  const { data, loading, error, refresh, refreshAsync } = useRequest(
    async () => {
      const [targets, granted] = await Promise.all([
        api.request<{ data: AppRoute[] }>({
          url: 'desktopRoutes:listRolePermissionTargets',
          params: { layout: appUid },
        }),
        api.request<{ data: Array<{ id: number }> }>({
          url: `roles/${encodeURIComponent(roleName)}/desktopRoutes:list`,
          params: { paginate: false, filter: { 'uiLayouts.uid': appUid } },
        }),
      ]);
      return {
        routes: targets.data.data || [],
        selected: (granted.data.data || []).map((route) => route.id),
      };
    },
    { refreshDeps: [api, roleName, appUid] },
  );
  const routes = data?.routes ?? [];
  const selected = data?.selected ?? [];
  const ids = getRouteIds(routes);
  const selectedCount = ids.filter((id) => selected.includes(id)).length;

  async function save(next: number[]) {
    const changes = getPermissionChanges(routes, selected, next);
    const resource = api.resource('roles.desktopRoutes', roleName);
    setSaving(true);
    try {
      if (changes.remove.length) {
        await resource.remove({ values: changes.remove });
      }
      if (changes.add.length) {
        await resource.add({ values: changes.add });
      }
      message.success(t('Saved successfully'));
    } catch {
      // The API client already shows the message returned by the server.
    } finally {
      await refreshAsync();
      setSaving(false);
    }
  }

  function toTree(items: AppRoute[]): TreeDataNode[] {
    return items
      .filter((route) => !route.hidden)
      .map((route) => ({
        key: route.id,
        title: route.title ? t(route.title) : t('Unnamed'),
        children: toTree(route.children ?? []),
      }));
  }

  if (error) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('Failed to load permissions')}
        action={<Button onClick={refresh}>{t('Retry')}</Button>}
      />
    );
  }
  if (!data) {
    return <Spin />;
  }
  if (!routes.length) {
    return <Empty description={t('This app has no pages yet')} />;
  }
  return (
    <Spin spinning={loading || saving}>
      <Checkbox
        checked={selectedCount === ids.length}
        indeterminate={selectedCount > 0 && selectedCount < ids.length}
        onChange={(event) => save(event.target.checked ? ids : [])}
      >
        {t('All')}
      </Checkbox>
      <Tree
        key={appUid}
        checkable
        checkStrictly
        defaultExpandAll
        selectable={false}
        treeData={toTree(routes)}
        checkedKeys={{ checked: selected, halfChecked: [] }}
        onCheck={(_keys, info) => save(toggleRoute(routes, selected, Number(info.node.key), info.checked))}
      />
    </Spin>
  );
}

export default function NextAppPermissionsTab({ activeKey, activeRole }: PermissionTabProps) {
  const api = useApp().apiClient;
  const t = useT();
  const [pickedUid, setPickedUid] = useState<string>();
  const active = activeKey === 'next-app-routes' && !!activeRole;
  const { data: apps = [], loading } = useRequest(
    async () => {
      const response = await api.request<{ data: AppOption[] }>({ url: 'uiLayouts:listRolePermissionTargets' });
      return (response.data.data || []).filter((layout) => isNextAppUid(layout.uid));
    },
    { ready: active, refreshDeps: [api, active] },
  );

  if (!active || !activeRole) {
    return null;
  }
  const appUid = apps.some((item) => item.uid === pickedUid) ? pickedUid : apps[0]?.uid;

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Select
        aria-label={t('App')}
        loading={loading}
        style={{ minWidth: 240 }}
        value={appUid}
        onChange={setPickedUid}
        options={apps.map((item) => ({ value: item.uid, label: item.title }))}
        placeholder={t('No apps configured. Create your first Next App to start.')}
      />
      {appUid && (
        <AppRoutePermissions key={`${activeRole.name}:${appUid}`} roleName={activeRole.name} appUid={appUid} />
      )}
    </Space>
  );
}
