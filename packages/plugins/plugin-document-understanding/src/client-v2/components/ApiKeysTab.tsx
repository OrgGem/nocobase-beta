// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, message, Select, Space, Table, Typography } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { useT } from '../locale';
import { errorMessage, unwrapData } from '../types';
import { RolePolicyEditor } from './RolePermissionsTab';

interface LegacyProfile {
  id: number;
  name: string;
  tenantId: string;
  status: string;
  legacyStatus?: string;
}

interface DuRoleOption {
  name: string;
  title: string;
  hasPolicy: boolean;
  enabled: boolean;
  tenantId: string | null;
}

export interface ApiKeysTabProps {
  selectedRoleName?: string;
  onRoleChange?: (roleName?: string) => void;
  onBackToMappedRoles?: () => void;
  onPolicyChanged?: () => void;
}

export const ApiKeysTab = ({
  selectedRoleName,
  onRoleChange,
  onBackToMappedRoles,
  onPolicyChanged,
}: ApiKeysTabProps = {}) => {
  const { api } = useFlowContext();
  const t = useT();
  const [roleName, setRoleName] = useState<string | undefined>(selectedRoleName);
  const [roles, setRoles] = useState<DuRoleOption[]>([]);
  const [loadingRoles, setLoadingRoles] = useState(false);
  const [profiles, setProfiles] = useState<LegacyProfile[]>([]);
  const [profileId, setProfileId] = useState<number>();
  const [preview, setPreview] = useState<Record<string, unknown>>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setRoleName(selectedRoleName);
    setPreview(undefined);
  }, [selectedRoleName]);

  const loadRoles = useCallback(async () => {
    setLoadingRoles(true);
    try {
      const response = await api.request({ url: 'docUnderstanding:listRoles' });
      const items = unwrapData<DuRoleOption[]>(response, []);
      setRoles(items);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setLoadingRoles(false);
    }
  }, [api]);

  useEffect(() => {
    loadRoles();
  }, [loadRoles]);

  useEffect(() => {
    let cancelled = false;
    api
      .request({ url: 'docUnderstanding:listLegacyProfiles' })
      .then((response) => {
        if (!cancelled) setProfiles(unwrapData<LegacyProfile[]>(response, []));
      })
      .catch((error) => {
        if (!cancelled) message.error(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const importProfile = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const response = await api.request({
        url: 'docUnderstanding:importLegacyProfile',
        method: 'POST',
        data: { id: profileId, roleName, dryRun },
      });
      setPreview(unwrapData<Record<string, unknown>>(response, {}));
      if (!dryRun) {
        setRevision((value) => value + 1);
        await loadRoles();
        onPolicyChanged?.();
        message.success(t('Legacy profile imported as disabled policy.'));
      }
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const roleOptions = roles.map((role) => {
    const baseLabel = role.title && role.title !== role.name ? `${role.title} (${role.name})` : role.name;
    const statusLabel = role.hasPolicy
      ? role.enabled
        ? ` — ${t('DU policy enabled')}`
        : ` — ${t('DU policy disabled')}`
      : '';
    return {
      value: role.name,
      label: `${baseLabel}${statusLabel}`,
    };
  });

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t('DU uses NocoBase API keys')}
        description={t('NocoBase API keys setup guide')}
      />
      <Typography.Paragraph copyable code>
        {'Authorization: Bearer <NocoBase API key>'}
      </Typography.Paragraph>
      <Card
        title={t('DU role policy')}
        extra={
          onBackToMappedRoles && (
            <Button size="small" onClick={onBackToMappedRoles}>
              {t('Back to mapped roles')}
            </Button>
          )
        }
      >
        <Space wrap style={{ marginBottom: 16 }}>
          <Select
            showSearch
            allowClear
            aria-label={t('Role name')}
            placeholder={t('Select a NocoBase role')}
            style={{ minWidth: 320 }}
            loading={loadingRoles}
            value={roleName}
            optionFilterProp="label"
            options={roleOptions}
            onChange={(value) => {
              const next = value || undefined;
              setRoleName(next);
              onRoleChange?.(next);
              setPreview(undefined);
            }}
          />
          <Button loading={loadingRoles} onClick={loadRoles}>
            {t('Refresh roles')}
          </Button>
        </Space>
        <RolePolicyEditor
          key={`${roleName}-${revision}`}
          roleName={roleName}
          api={api}
          onSaved={() => {
            loadRoles();
            onPolicyChanged?.();
          }}
        />
      </Card>
      <Card title={t('Legacy DU profiles')}>
        <Alert
          type="warning"
          message={t('Legacy DU keys are retired. Only profile metadata can be imported.')}
          style={{ marginBottom: 16 }}
        />
        <Table
          rowKey="id"
          dataSource={profiles}
          columns={['id', 'name', 'tenantId', 'status', 'legacyStatus'].map((dataIndex) => ({
            dataIndex,
            title: t(`Legacy profile ${dataIndex}`),
          }))}
        />
        <Space wrap>
          <Select
            aria-label={t('Legacy DU profiles')}
            style={{ minWidth: 220 }}
            value={profileId}
            onChange={(value) => {
              setProfileId(value);
              setPreview(undefined);
            }}
            options={profiles.map((profile) => ({ value: profile.id, label: `${profile.name} (#${profile.id})` }))}
          />
          <Button disabled={!roleName || !profileId} loading={busy} onClick={() => importProfile(true)}>
            {t('Preview import')}
          </Button>
          <Button disabled={!preview || !roleName || !profileId} loading={busy} onClick={() => importProfile(false)}>
            {t('Import disabled policy')}
          </Button>
        </Space>
        {preview && <pre>{JSON.stringify(preview, null, 2)}</pre>}
      </Card>
    </Space>
  );
};
