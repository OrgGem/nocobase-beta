// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, message, Select, Space, Table, Typography } from 'antd';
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

export const ApiKeysTab = () => {
  const { api } = useFlowContext();
  const t = useT();
  const [roleName, setRoleName] = useState<string>();
  const [roleInput, setRoleInput] = useState('');
  const [profiles, setProfiles] = useState<LegacyProfile[]>([]);
  const [profileId, setProfileId] = useState<number>();
  const [preview, setPreview] = useState<Record<string, unknown>>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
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
        message.success(t('Legacy profile imported as disabled policy.'));
      }
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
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
      <Card title={t('DU role policy')}>
        <Space style={{ marginBottom: 16 }}>
          <Input
            aria-label={t('Role name')}
            placeholder={t('Role name')}
            value={roleInput}
            onChange={(event) => setRoleInput(event.target.value)}
          />
          <Button
            onClick={() => {
              setRoleName(roleInput.trim());
              setPreview(undefined);
            }}
          >
            {t('Load role')}
          </Button>
        </Space>
        <RolePolicyEditor key={`${roleName}-${revision}`} roleName={roleName} api={api} />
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
