// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Select, Space, Tabs, message } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { EndpointDef, PipelineDef, errorMessage, unwrapData } from '../types';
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
  const [enablingAdminRole, setEnablingAdminRole] = useState(false);

  const loadRoles = useCallback(async () => {
    const response = await api.request({ url: 'docUnderstanding:getMyRoles' });
    const choices = unwrapData<Array<{ roleName: string; tenantId: string }>>(response, []);
    setRoles(choices);
    if (choices.length >= 1) {
      setRoleName((prev) => prev || choices[0].roleName);
    }
    return choices;
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    loadRoles().catch((error) => {
      if (!cancelled) setRoleError(errorMessage(error));
    });
    return () => {
      cancelled = true;
    };
  }, [loadRoles]);

  const handleEnableCurrentAdminRole = async () => {
    setEnablingAdminRole(true);
    try {
      const pipelinesRes = await api.request({ url: 'docUnderstanding:listPipelines' }).catch(() => null);
      const pipelines = unwrapData<PipelineDef[]>(pipelinesRes, []);
      await api.request({
        url: 'docUnderstanding:saveRolePolicy',
        method: 'POST',
        data: {
          values: {
            roleName: 'admin',
            enabled: true,
            tenantId: 'default',
            allowedBusinesses: ['*'],
            allowedActions: ['*'],
            allowedPipelineIds: pipelines.map((p: PipelineDef | EndpointDef) => p.id),
            requestDefaults: {},
            lockedFields: [],
          },
        },
      });
      const updated = await loadRoles();
      if (updated.length > 0) {
        setRoleName(updated[0].roleName);
      }
      message.success(t('Enabled DU execution policy for admin role'));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setEnablingAdminRole(false);
    }
  };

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
        <Space style={{ marginBlock: 12 }} wrap>
          <label htmlFor="du-runtime-role">{t('DU execution role')}</label>
          <Select
            id="du-runtime-role"
            style={{ minWidth: 240 }}
            value={roleName}
            onChange={setRoleName}
            placeholder={t('Select one DU role before running Document Understanding.')}
            options={roles.map((role) => ({ value: role.roleName, label: `${role.roleName} (${role.tenantId})` }))}
          />
          {roles.length === 0 && (
            <Button size="small" htmlType="button" loading={enablingAdminRole} onClick={handleEnableCurrentAdminRole}>
              {t('Quick-enable admin role')}
            </Button>
          )}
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
