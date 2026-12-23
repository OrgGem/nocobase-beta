// SPDX-License-Identifier: Apache-2.0

import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useRequest } from 'ahooks';
import { Alert, App, Button, Card, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table } from 'antd';
import React, { useState } from 'react';
import { isValidAppSlug, NEXT_APP_LAYOUT_TYPES, type NextAppLayoutType } from '../shared/nextApp';
import { useT } from './locale';

interface NextAppRecord {
  uid: string;
  slug: string;
  title: string;
  layoutType: NextAppLayoutType;
  routePath: string;
  enabled: boolean;
}

interface FormValues {
  slug: string;
  title: string;
  layoutType: NextAppLayoutType;
  enabled: boolean;
}

export default function NextAppSettings() {
  const app = useApp();
  const api = app.apiClient;
  const t = useT();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [editing, setEditing] = useState<NextAppRecord | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { data, loading, error, refresh, refreshAsync } = useRequest(
    async () => {
      const response = await api.request<{ data: NextAppRecord[] }>({ url: 'nextApps:list' });
      return response.data.data || [];
    },
    { refreshDeps: [api] },
  );
  const layoutTypeLabels: Record<NextAppLayoutType, string> = { desktop: t('Desktop'), mobile: t('Mobile') };

  function openModal(record: NextAppRecord | null) {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue(record ?? { slug: '', title: '', layoutType: 'desktop', enabled: true });
    setModalOpen(true);
  }

  async function mutate(url: string, filterByTk: string | undefined, values: Partial<FormValues> | undefined) {
    setSaving(true);
    try {
      await api.request({ url, method: 'post', params: filterByTk ? { filterByTk } : undefined, data: values });
      message.success(t('Saved successfully'));
      await refreshAsync();
      return true;
    } catch {
      // The API client already shows the message returned by the server.
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function save(values: FormValues) {
    const saved = editing
      ? await mutate('nextApps:update', editing.uid, { title: values.title, enabled: values.enabled })
      : await mutate('nextApps:create', undefined, values);
    if (saved) {
      setModalOpen(false);
    }
  }

  return (
    <Card bordered={false}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {error && (
          <Alert
            type="error"
            showIcon
            message={t('Failed to load apps')}
            action={<Button onClick={refresh}>{t('Retry')}</Button>}
          />
        )}
        <Alert
          type="info"
          showIcon
          message={t(
            'Open an app to build its menu and pages with the UI editor. Reload open tabs after changes here.',
          )}
          description={t(
            'New pages are granted automatically to roles that allow new routes by default. Review access in Roles.',
          )}
        />
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openModal(null)}>
          {t('Add new app')}
        </Button>
        <Table<NextAppRecord>
          rowKey="uid"
          loading={loading}
          dataSource={error ? [] : data}
          pagination={false}
          locale={{ emptyText: t('No apps configured. Create your first Next App to start.') }}
          columns={[
            { title: t('Title'), dataIndex: 'title' },
            {
              title: t('Path'),
              dataIndex: 'routePath',
              render: (routePath: string) => (
                <a href={app.getHref(routePath)} target="_blank" rel="noopener noreferrer">
                  {app.getHref(routePath)}
                </a>
              ),
            },
            {
              title: t('Layout'),
              dataIndex: 'layoutType',
              render: (layoutType: NextAppLayoutType) => layoutTypeLabels[layoutType],
            },
            {
              title: t('Enabled'),
              dataIndex: 'enabled',
              render: (enabled: boolean, record) => (
                <Switch
                  checked={enabled}
                  disabled={saving}
                  aria-label={`${t('Enabled')}: ${record.title}`}
                  onChange={(checked) => mutate('nextApps:update', record.uid, { enabled: checked })}
                />
              ),
            },
            {
              title: t('Actions'),
              render: (_, record) => (
                <Space>
                  <Button
                    type="text"
                    icon={<EditOutlined />}
                    aria-label={`${t('Edit')}: ${record.title}`}
                    onClick={() => openModal(record)}
                  />
                  <Popconfirm
                    title={t('Delete this app with all of its menus, pages and blocks?')}
                    onConfirm={() => mutate('nextApps:destroy', record.uid, undefined)}
                  >
                    <Button
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={`${t('Delete')}: ${record.title}`}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Space>

      <Modal
        title={editing ? t('Edit App') : t('Add new app')}
        open={modalOpen}
        confirmLoading={saving}
        onOk={form.submit}
        onCancel={() => setModalOpen(false)}
        forceRender
      >
        <Form<FormValues> form={form} layout="vertical" onFinish={save}>
          <Form.Item
            name="slug"
            label={t('Sub-path')}
            extra={t('Cannot be changed later')}
            rules={[
              {
                validator: async (_rule, value) => {
                  if (!editing && !isValidAppSlug(value)) {
                    throw new Error(t('Use lowercase letters, numbers and hyphens; reserved names are not allowed'));
                  }
                },
              },
            ]}
          >
            <Input addonBefore="/hub/" disabled={!!editing} />
          </Form.Item>
          <Form.Item
            name="title"
            label={t('App Title')}
            rules={[{ required: true, whitespace: true, message: t('Please input app title') }]}
          >
            <Input maxLength={255} />
          </Form.Item>
          <Form.Item name="layoutType" label={t('Layout')}>
            <Select
              disabled={!!editing}
              options={NEXT_APP_LAYOUT_TYPES.map((value) => ({ value, label: layoutTypeLabels[value] }))}
            />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
