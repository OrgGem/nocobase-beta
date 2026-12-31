/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState } from 'react';
import { Button, Card, Form, Input, Modal, Select, Space, Table, Tag, Typography, type TableColumnsType } from 'antd';
import { useDebounceFn, useRequest } from 'ahooks';
import { useFlowContext } from '@nocobase/flow-engine';

import { useT } from '../locale';
import { useSkillRegistryPermissions } from '../permissions';
import { unwrapListMeta, unwrapRecords } from './api';
import { MarkdownSkillDetailDrawer } from './MarkdownSkillDetail';

type MarkdownSkill = {
  id: string;
  namespace: string;
  slug: string;
  displayName: string;
  description?: string;
  content: string;
  tags?: string[];
  visibility: 'private' | 'shared';
  status: 'draft' | 'published';
  packageId?: string;
  updatedAt?: string;
};

type SkillFormValues = {
  namespace: string;
  slug: string;
  displayName: string;
  description: string;
  content: string;
  tags: string[];
  visibility: 'private' | 'shared';
};

export default function MarkdownSkillsPage() {
  const ctx = useFlowContext();
  const t = useT();
  const { canMarkdown } = useSkillRegistryPermissions();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const applySearch = (value: string) => {
    setPage(1);
    setSearch(value.trim());
  };
  const deferredSearch = useDebounceFn(applySearch, { wait: 300 });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<MarkdownSkill | null>(null);
  const [viewSkillId, setViewSkillId] = useState<string | undefined>();
  const [publishSkill, setPublishSkill] = useState<MarkdownSkill | null>(null);
  const [shareSkill, setShareSkill] = useState<MarkdownSkill | null>(null);
  const [shareSearch, setShareSearch] = useState('');
  const [sharePage, setSharePage] = useState(1);
  const userPageSize = 20;
  const [form] = Form.useForm<SkillFormValues>();
  const [publishForm] = Form.useForm<{ version: string; channel: string }>();
  const pageSize = 50;

  const request = useRequest(
    () =>
      ctx.api.request({
        url: 'skillRegistryAdmin:listMyMarkdownSkills',
        method: 'post',
        data: {
          page,
          pageSize,
          q: search || undefined,
        },
      }),
    { refreshDeps: [page, search] },
  );

  const skills = unwrapRecords<MarkdownSkill>(request.data);
  const total = unwrapListMeta(request.data)?.count ?? skills.length;

  const refresh = async () => {
    await request.refreshAsync();
  };

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({
      namespace: '',
      slug: '',
      displayName: '',
      description: '',
      content: '',
      tags: [],
      visibility: 'shared',
    });
    setOpen(true);
  };

  const openEdit = (skill: MarkdownSkill) => {
    setEditing(skill);
    form.setFieldsValue({
      namespace: skill.namespace,
      slug: skill.slug,
      displayName: skill.displayName,
      description: skill.description || '',
      content: skill.content,
      tags: skill.tags || [],
      visibility: skill.visibility || 'shared',
    });
    setOpen(true);
  };

  const showSkillError = (error: unknown) => {
    if (error && typeof error === 'object' && 'errorFields' in error) return;
    const detail = ctx.api.toErrMessages(error)?.[0];
    if (detail?.code === 'VERSION_IMMUTABLE') {
      ctx.message.error(t('This version cannot be reused. Publish with a new version number.'));
    } else if (detail?.code === 'PACKAGE_IDENTITY_COLLISION') {
      ctx.message.error(t('This package already belongs to another skill. Choose a different namespace or slug.'));
    } else {
      ctx.message.error(detail?.message || t('Action failed'));
    }
  };

  const saveSkill = async () => {
    if (!canMarkdown) {
      return;
    }
    try {
      const values = await form.validateFields();
      const payload = {
        ...values,
        tags: values.tags || [],
      };
      if (editing) {
        await ctx.api.request({
          url: 'skillRegistryAdmin:updateMarkdown',
          method: 'post',
          skipNotify: true,
          data: { ...payload, markdownSkillId: editing.id },
        });
      } else {
        await ctx.api.request({
          url: 'skillRegistryAdmin:createMarkdown',
          method: 'post',
          skipNotify: true,
          data: payload,
        });
      }
      ctx.message.success(editing ? t('Skill updated') : t('Skill created'));
      setOpen(false);
      if (!editing && page > 1) {
        setPage(1);
      } else {
        await refresh();
      }
    } catch (error) {
      showSkillError(error);
    }
  };

  const handlePublish = async () => {
    if (!publishSkill) {
      return;
    }
    try {
      const values = await publishForm.validateFields();
      await ctx.api.request({
        url: 'skillRegistryAdmin:publishMarkdown',
        method: 'post',
        skipNotify: true,
        data: { markdownSkillId: publishSkill.id, version: values.version, channel: values.channel || 'stable' },
      });
      ctx.message.success(t('Skill published'));
      setPublishSkill(null);
      await refresh();
    } catch (error) {
      showSkillError(error);
    }
  };

  const query = shareSearch.trim();
  const usersRequest = useRequest(
    () =>
      ctx.api.request({
        url: 'users:list',
        method: 'get',
        params: {
          filter: query
            ? JSON.stringify({
                $or: [
                  { nickname: { $includes: query } },
                  { email: { $includes: query } },
                  { username: { $includes: query } },
                ],
              })
            : undefined,
          fields: ['id', 'nickname', 'username', 'email'],
          sort: ['id'],
          page: sharePage,
          pageSize: userPageSize,
        },
      }),
    { ready: Boolean(shareSkill), debounceWait: 200, refreshDeps: [query, sharePage, shareSkill?.id] },
  );
  const users = unwrapRecords<{ id: string | number; nickname?: string; email?: string; username?: string }>(
    usersRequest.data,
  );
  const userTotal = unwrapListMeta(usersRequest.data)?.count ?? users.length;

  const sharesRequest = useRequest(
    () =>
      ctx.api.request({
        url: 'skillRegistryAdmin:listMarkdownShares',
        method: 'post',
        data: { markdownSkillId: shareSkill?.id },
      }),
    { ready: Boolean(shareSkill), refreshDeps: [shareSkill?.id] },
  );

  const sharedUserIds = new Set(
    unwrapRecords<{ userId: string | number }>(sharesRequest.data).map((item) => String(item.userId)),
  );

  const shareWithUser = async (userId: string | number) => {
    if (!shareSkill) {
      return;
    }
    try {
      await ctx.api.request({
        url: 'skillRegistryAdmin:shareMarkdown',
        method: 'post',
        data: { markdownSkillId: shareSkill.id, userId },
      });
      ctx.message.success(t('Shared'));
      await sharesRequest.refreshAsync();
    } catch {
      ctx.message.error(t('Action failed'));
    }
  };

  const unshareUser = async (userId: string | number) => {
    if (!shareSkill) {
      return;
    }
    try {
      await ctx.api.request({
        url: 'skillRegistryAdmin:unshareMarkdown',
        method: 'post',
        data: { markdownSkillId: shareSkill.id, userId },
      });
      ctx.message.success(t('Unshared'));
      await sharesRequest.refreshAsync();
    } catch {
      ctx.message.error(t('Action failed'));
    }
  };

  const columns: TableColumnsType<MarkdownSkill> = [
    {
      title: t('Name'),
      key: 'displayName',
      render: (_, record) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{record.displayName}</Typography.Text>
          <Typography.Text type="secondary">{`${record.namespace}/${record.slug}`}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Status'),
      key: 'status',
      render: (_, record) => <Tag>{record.status}</Tag>,
    },
    {
      title: t('Visibility'),
      key: 'visibility',
      render: (_, record) => <Tag>{record.visibility}</Tag>,
    },
    { title: t('Updated'), key: 'updatedAt', render: (_, record) => record.updatedAt || '—' },
    {
      title: t('Run'),
      key: 'actions',
      render: (_, record) => (
        <Space wrap>
          <Button onClick={() => setViewSkillId(record.id)}>{t('View')}</Button>
          <Button onClick={() => openEdit(record)}>{t('Edit')}</Button>
          <Button
            onClick={() => {
              publishForm.setFieldsValue({ version: '', channel: 'stable' });
              setPublishSkill(record);
            }}
          >
            {t('Publish')}
          </Button>
          {record.visibility === 'shared' && record.status === 'published' ? (
            <Button
              onClick={() => {
                setShareSearch('');
                setSharePage(1);
                setShareSkill(record);
              }}
            >
              {t('Share')}
            </Button>
          ) : null}
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={t('Markdown skills')}
      extra={
        <Space>
          <Button onClick={refresh} loading={request.loading}>
            {t('Refresh')}
          </Button>
          {canMarkdown ? (
            <Button type="primary" onClick={openCreate}>
              {t('Create skill')}
            </Button>
          ) : null}
        </Space>
      }
    >
      <Input.Search
        allowClear
        aria-label={t('Search skills')}
        placeholder={t('Search skills')}
        maxLength={200}
        style={{ width: 'min(360px, 68vw)', marginBottom: 16 }}
        onChange={(event) => deferredSearch.run(event.target.value)}
        onSearch={(value) => {
          deferredSearch.cancel();
          applySearch(value);
        }}
      />
      <Table
        aria-label={t('Markdown skills')}
        rowKey="id"
        loading={request.loading}
        dataSource={skills}
        pagination={{ current: page, pageSize, total, onChange: setPage, showSizeChanger: false }}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('No data') }}
        columns={columns}
      />
      <Modal
        title={editing ? t('Edit skill') : t('Create skill')}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={saveSkill}
        okText={t('Save')}
        cancelText={t('Cancel')}
        width="min(900px, 95vw)"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            namespace: '',
            slug: '',
            displayName: '',
            description: '',
            content: '',
            tags: [],
            visibility: 'shared',
          }}
        >
          <Form.Item name="namespace" label={t('Namespace')} rules={[{ required: true }]}>
            <Input disabled={Boolean(editing?.packageId)} placeholder="acme" />
          </Form.Item>
          <Form.Item name="slug" label={t('Slug')} rules={[{ required: true }]}>
            <Input disabled={Boolean(editing?.packageId)} placeholder="my-skill" />
          </Form.Item>
          <Form.Item name="displayName" label={t('Display name')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="description" label={t('Description')}>
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item
            name="content"
            label={t('Markdown content')}
            rules={[{ required: true }]}
            extra={t('Only markdown content is accepted.')}
          >
            <Input.TextArea rows={10} />
          </Form.Item>
          <Form.Item name="tags" label={t('Tags')}>
            <Select mode="tags" />
          </Form.Item>
          <Form.Item
            name="visibility"
            label={t('Visibility')}
            rules={[{ required: true }]}
            extra={
              editing?.packageId && editing.visibility === 'shared'
                ? t('Saving as private revokes all existing shares immediately.')
                : undefined
            }
          >
            <Select
              options={[
                { value: 'shared', label: t('Shared') },
                { value: 'private', label: t('Private') },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={t('Publish skill')}
        open={Boolean(publishSkill)}
        onCancel={() => setPublishSkill(null)}
        onOk={handlePublish}
        okText={t('Publish')}
        cancelText={t('Cancel')}
      >
        <Form form={publishForm} layout="vertical" initialValues={{ version: '', channel: 'stable' }}>
          <Form.Item name="version" label={t('Version')} rules={[{ required: true }]}>
            <Input placeholder="1.0.0" autoFocus />
          </Form.Item>
          <Form.Item name="channel" label={t('Channel')} rules={[{ required: true }]}>
            <Input placeholder="stable" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={t('Share skill')}
        open={Boolean(shareSkill)}
        onCancel={() => setShareSkill(null)}
        footer={null}
        width="min(900px, 95vw)"
      >
        {shareSkill ? (
          <>
            <Input.Search
              allowClear
              placeholder={t('Search users')}
              value={shareSearch}
              onChange={(event) => {
                setSharePage(1);
                setShareSearch(event.target.value);
              }}
              style={{ marginBottom: 16 }}
            />
            <Table
              aria-label={t('Users')}
              rowKey="id"
              loading={usersRequest.loading || sharesRequest.loading}
              dataSource={users}
              pagination={{
                current: sharePage,
                pageSize: userPageSize,
                total: userTotal,
                onChange: setSharePage,
                showSizeChanger: false,
              }}
              scroll={{ y: 300 }}
              locale={{ emptyText: t('No data') }}
              columns={[
                {
                  title: t('User'),
                  key: 'user',
                  render: (_, record) => (
                    <Space direction="vertical" size={0}>
                      <Typography.Text>{record.nickname || record.username || record.id}</Typography.Text>
                      {record.email ? <Typography.Text type="secondary">{record.email}</Typography.Text> : null}
                    </Space>
                  ),
                },
                {
                  title: t('Actions'),
                  key: 'actions',
                  render: (_, record) => {
                    const isShared = sharedUserIds.has(String(record.id));
                    return isShared ? (
                      <Button onClick={() => unshareUser(record.id)}>{t('Unshare')}</Button>
                    ) : (
                      <Button onClick={() => shareWithUser(record.id)}>{t('Share')}</Button>
                    );
                  },
                },
              ]}
            />
          </>
        ) : null}
      </Modal>
      <MarkdownSkillDetailDrawer skillId={viewSkillId} onClose={() => setViewSkillId(undefined)} />
    </Card>
  );
}
