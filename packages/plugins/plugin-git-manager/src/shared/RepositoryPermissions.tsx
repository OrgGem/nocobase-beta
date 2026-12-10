/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '@nocobase/client-v2';
import { useTranslation } from 'react-i18next';
import { Table, Checkbox, Spin, Typography, message } from 'antd';

type RepositoryId = number | string;
type Repository = { id: RepositoryId; name: string; repoUrl: string };
type Permissions = { read: RepositoryId[]; write: RepositoryId[] };
type PermissionResponse = Permissions & { repositories: Repository[] };

export const RepositoryPermissions = ({ activeRole }: { activeRole?: { name: string; title?: string } }) => {
  const api = useApp().apiClient;
  const { t } = useTranslation('plugin-git-manager');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [permissions, setPermissions] = useState<Permissions>({ read: [], write: [] });

  useEffect(() => {
    if (!activeRole?.name) return;
    let canceled = false;
    async function loadData() {
      setLoading(true);
      try {
        const response = await api.request<{ data: PermissionResponse }>({
          url: 'gitManager:rolePermissions',
          method: 'get',
          params: { roleName: activeRole.name },
        });
        if (canceled) return;
        const data = response.data.data;
        setRepositories(data.repositories || []);
        setPermissions({ read: data.read || [], write: data.write || [] });
      } catch {
        if (!canceled) message.error(t('Failed to load repository permissions'));
      } finally {
        if (!canceled) setLoading(false);
      }
    }
    loadData();
    return () => {
      canceled = true;
    };
  }, [activeRole?.name, api, t]);

  const handleToggle = async (repositoryId: RepositoryId, actionName: keyof Permissions, checked: boolean) => {
    if (savingRef.current || !activeRole?.name) return;
    savingRef.current = true;
    setSaving(true);
    const currentList = permissions[actionName];
    const newList = checked
      ? [...new Set([...currentList, repositoryId])]
      : currentList.filter((id) => String(id) !== String(repositoryId));
    const next = { ...permissions, [actionName]: newList };
    try {
      await api.request({
        url: 'gitManager:updateRolePermissions',
        method: 'post',
        data: { roleName: activeRole.name, values: next },
      });
      setPermissions(next);
    } catch {
      message.error(t('Failed to update permissions'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const columns = [
    { title: t('Repository Name'), dataIndex: 'name', key: 'name' },
    { title: t('Repository URL'), dataIndex: 'repoUrl', key: 'repoUrl', ellipsis: true },
    ...(['read', 'write'] as const).map((action) => ({
      title: t(action === 'read' ? 'Read (List, Browse Files, View History)' : 'Write (Clone, Pull, Push, Review)'),
      key: action,
      width: 160,
      render: (_: unknown, record: Repository) => (
        <Checkbox
          aria-label={t(action === 'read' ? 'Read access to {{name}}' : 'Write access to {{name}}', {
            name: record.name,
          })}
          disabled={loading || saving}
          checked={permissions[action].some((id) => String(id) === String(record.id))}
          onChange={(event) => handleToggle(record.id, action, event.target.checked)}
        />
      ),
    })),
  ];

  if (loading && !repositories.length) return <Spin />;
  return (
    <div style={{ padding: 16 }} aria-busy={loading || saving}>
      <Typography.Paragraph type="secondary">
        {t('Configure repository permissions for {{role}}', { role: activeRole?.title || activeRole?.name })}
      </Typography.Paragraph>
      <Table dataSource={repositories} columns={columns} rowKey="id" pagination={false} size="small" bordered />
    </div>
  );
};
