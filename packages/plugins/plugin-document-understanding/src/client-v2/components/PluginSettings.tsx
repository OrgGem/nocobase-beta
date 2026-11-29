// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState } from 'react';
import { Alert, Select, Space, Tabs } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { errorMessage, unwrapData } from '../types';
import { useT } from '../locale';
import { ServiceConfigTab } from './ServiceConfigTab';
import { OperationsTab } from './OperationsTab';
import { ApiKeysTab } from './ApiKeysTab';
import { EndpointsTab } from './EndpointsTab';
import { PipelinesTab } from './PipelinesTab';
import { JobsTab } from './JobsTab';

export const PluginSettings = ({ embedded = false }: { embedded?: boolean }) => {
  const t = useT();
  const { api } = useFlowContext();
  const [roles, setRoles] = useState<Array<{ roleName: string; tenantId: string }>>([]);
  const [roleName, setRoleName] = useState<string>();
  const [roleError, setRoleError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    api
      .request({ url: 'docUnderstanding:getMyRoles' })
      .then((response) => {
        if (cancelled) return;
        const choices = unwrapData<Array<{ roleName: string; tenantId: string }>>(response, []);
        setRoles(choices);
        if (choices.length === 1) setRoleName(choices[0].roleName);
      })
      .catch((error) => {
        if (!cancelled) setRoleError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <div style={{ backgroundColor: 'var(--nb-box-bg)', minHeight: embedded ? undefined : '100vh' }}>
      {!embedded && (
        <div style={{ padding: '16px 24px', backgroundColor: '#fff', borderBottom: '1px solid #f0f0f0' }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 500 }}>
            {t('Document Understanding - Pipeline Orchestrator')}
          </h2>
        </div>
      )}
      <div style={{ padding: embedded ? 0 : '0 24px 24px' }}>
        <Space style={{ marginBlock: 12 }}>
          <label htmlFor="du-runtime-role">{t('DU execution role')}</label>
          <Select
            id="du-runtime-role"
            style={{ minWidth: 240 }}
            value={roleName}
            onChange={setRoleName}
            placeholder={t('Select one DU role before running Document Understanding.')}
            options={roles.map((role) => ({ value: role.roleName, label: `${role.roleName} (${role.tenantId})` }))}
          />
        </Space>
        {roleError && <Alert type="error" message={roleError} />}
        <Tabs
          defaultActiveKey="config"
          items={[
            {
              key: 'config',
              label: t('Service Config'),
              children: <ServiceConfigTab />,
            },
            {
              key: 'operations',
              label: t('Operations'),
              children: roleName ? (
                <OperationsTab key={roleName} roleName={roleName} />
              ) : (
                <Alert message={t('Select one DU role before running Document Understanding.')} />
              ),
            },
            {
              key: 'api-keys',
              label: t('API Keys'),
              children: <ApiKeysTab />,
            },
            {
              key: 'endpoints',
              label: t('Endpoints'),
              children: <EndpointsTab />,
            },
            {
              key: 'pipelines',
              label: t('Pipelines'),
              children: <PipelinesTab key={roleName} roleName={roleName} />,
            },
            {
              key: 'jobs',
              label: t('Jobs history'),
              children: roleName ? (
                <JobsTab key={roleName} roleName={roleName} />
              ) : (
                <Alert message={t('Select one DU role before running Document Understanding.')} />
              ),
            },
          ]}
        />
      </div>
    </div>
  );
};

export default PluginSettings;
