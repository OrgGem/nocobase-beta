// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from 'react';
import { Alert, Button, Select, Space, Tabs, Typography } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { errorMessage, unwrapData } from '../types';
import { useT } from '../locale';
import { ServiceConfigTab } from './ServiceConfigTab';
import { ApiKeysTab } from './ApiKeysTab';
import { MappedRolesTab } from './MappedRolesTab';
import { EndpointsTab } from './EndpointsTab';
import { RequestsPage } from './RequestsPage';
import { FlowsPage } from './FlowsPage';

export const PluginSettings = ({ embedded = false }: { embedded?: boolean }) => {
  const t = useT();
  const { api } = useFlowContext();
  const [roles, setRoles] = useState<Array<{ roleName: string; tenantId: string }>>([]);
  const [roleName, setRoleName] = useState<string>();
  const [manage, setManage] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [settingsTab, setSettingsTab] = useState('mappedRoles');
  const [selectedPolicyRole, setSelectedPolicyRole] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [roleResponse, capabilities] = await Promise.all([
          api.request({ url: 'docUnderstanding:getMyRoles' }),
          api.request({ url: 'docUnderstanding:getWorkspaceCapabilities' }),
        ]);
        if (cancelled) return;
        const choices = unwrapData<Array<{ roleName: string; tenantId: string }>>(roleResponse, []);
        setRoles(choices);
        setRoleName((current) =>
          choices.some((choice) => choice.roleName === current) ? current : choices[0]?.roleName,
        );
        setManage(unwrapData<{ manage?: boolean }>(capabilities, {}).manage === true);
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [api, revision]);
  return (
    <div
      style={{ padding: embedded ? 0 : 24, minHeight: embedded ? undefined : '100vh', background: 'var(--nb-box-bg)' }}
    >
      {!embedded && <Typography.Title level={3}>{t('Document Understanding')}</Typography.Title>}
      <Space wrap style={{ marginBottom: 16 }}>
        <label htmlFor="du-runtime-role">{t('DU execution role')}</label>
        <Select
          id="du-runtime-role"
          style={{ minWidth: 240 }}
          value={roleName}
          onChange={setRoleName}
          options={roles.map((role) => ({ value: role.roleName, label: `${role.roleName} (${role.tenantId})` }))}
        />
        <Button onClick={() => setRevision((value) => value + 1)}>{t('Refresh roles')}</Button>
      </Space>
      {error && <Alert type="error" message={t(error)} />}
      <Tabs
        defaultActiveKey="requests"
        destroyInactiveTabPane
        items={[
          {
            key: 'requests',
            label: t('Requests'),
            children: roleName ? (
              <RequestsPage key={roleName} roleName={roleName} />
            ) : (
              <Alert message={t('Select one DU role before running Document Understanding.')} />
            ),
          },
          ...(manage
            ? [
                { key: 'flows', label: t('Flows'), children: <FlowsPage key={roleName} roleName={roleName} /> },
                {
                  key: 'settings',
                  label: t('Settings'),
                  children: (
                    <Tabs
                      activeKey={settingsTab}
                      onChange={setSettingsTab}
                      destroyInactiveTabPane
                      items={[
                        {
                          key: 'mappedRoles',
                          label: t('Mapped roles'),
                          children: (
                            <MappedRolesTab
                              onOpenRole={(targetRole) => {
                                setSelectedPolicyRole(targetRole);
                                setSettingsTab('permissions');
                              }}
                              onPolicyChanged={() => setRevision((value) => value + 1)}
                            />
                          ),
                        },
                        {
                          key: 'permissions',
                          label: t('Permissions and integration'),
                          children: (
                            <ApiKeysTab
                              selectedRoleName={selectedPolicyRole}
                              onRoleChange={setSelectedPolicyRole}
                              onBackToMappedRoles={() => setSettingsTab('mappedRoles')}
                              onPolicyChanged={() => setRevision((value) => value + 1)}
                            />
                          ),
                        },
                        { key: 'engine', label: t('Engine and readiness'), children: <ServiceConfigTab /> },
                        { key: 'connections', label: t('Connections'), children: <EndpointsTab /> },
                      ]}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
};
export default PluginSettings;
