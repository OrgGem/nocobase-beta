/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ReloadOutlined, SendOutlined } from '@ant-design/icons';
import type { APIClient } from '@nocobase/client-v2';
import { useRequest } from 'ahooks';
import { Alert, App, Button, Drawer, Empty, List, Space, Tag, Typography } from 'antd';
import React from 'react';
import { useT } from '../locale';
import type { OcrHistoryRow } from '../types';
import { formatOcrValue, loadVerifyHistories, replayVerifyCallback } from '../verification';

export function VerifyHistoryDrawer({
  open,
  onClose,
  api,
  collectionName,
  recordId,
  hasCallbackConfigured,
}: {
  open: boolean;
  onClose: () => void;
  api: Pick<APIClient, 'request'>;
  collectionName: string;
  recordId: string | number;
  hasCallbackConfigured?: boolean;
}) {
  const t = useT();
  const { message } = App.useApp();

  const historyList = useRequest(
    async () => {
      if (!open || !collectionName || recordId == null) return [];
      return loadVerifyHistories(api, collectionName, recordId);
    },
    { refreshDeps: [open, collectionName, recordId] },
  );

  const replay = useRequest(
    async (historyId: string | number) => {
      const res = await replayVerifyCallback(api, historyId);
      if (res.ok) {
        message.success(t('Callback replayed: {{status}}', { status: res.callback.callbackStatus || 'ok' }));
      } else {
        message.error(res.callback.callbackResponse || t('Callback replay failed'));
      }
      await historyList.refreshAsync();
    },
    { manual: true, onError: () => message.error(t('Callback replay failed')) },
  );

  const renderActionTag = (action: string) => {
    if (action === 'accept') return <Tag color="success">{t('Accept')}</Tag>;
    if (action === 'reject') return <Tag color="error">{t('Reject')}</Tag>;
    return <Tag>{t('Save draft')}</Tag>;
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('Verification history')}
      width={560}
      extra={
        <Button icon={<ReloadOutlined />} size="small" loading={historyList.loading} onClick={historyList.refresh}>
          {t('Refresh status')}
        </Button>
      }
    >
      {historyList.error && (
        <Alert type="error" showIcon message={t('Failed to load verification history')} style={{ marginBottom: 12 }} />
      )}
      <List<OcrHistoryRow>
        loading={historyList.loading}
        dataSource={historyList.data || []}
        locale={{ emptyText: <Empty description={t('No verification history yet')} /> }}
        renderItem={(row) => {
          const reviewer = row.createdBy?.nickname || row.createdBy?.username || '-';
          const canReplay = Boolean(row.action !== 'saveDraft' && (row.callbackUrl || hasCallbackConfigured));
          const mappedEntries = row.mappedColumns ? Object.entries(row.mappedColumns) : [];

          return (
            <List.Item style={{ alignItems: 'flex-start', paddingBlock: 12 }}>
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <Space size={6} wrap>
                    {renderActionTag(row.action)}
                    {row.status && <Tag color="processing">{row.status}</Tag>}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {reviewer}
                    </Typography.Text>
                  </Space>
                  {row.createdAt && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {new Date(row.createdAt).toLocaleString()}
                    </Typography.Text>
                  )}
                </div>

                {row.reason && (
                  <Typography.Text style={{ fontSize: 13 }}>
                    <strong>{t('Rejection reason')}:</strong> {row.reason}
                  </Typography.Text>
                )}

                {Array.isArray(row.changedItems) && row.changedItems.length > 0 && (
                  <div style={{ background: '#fafafa', padding: '6px 10px', borderRadius: 6, fontSize: 12 }}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                      {t('Edited fields')} ({row.changedItems.length})
                    </Typography.Text>
                    {row.changedItems.slice(0, 12).map((change, idx) => (
                      <div key={`${row.id}-chg-${idx}`}>
                        <code>{change.key || change.id || change.path}</code> →{' '}
                        <strong>{formatOcrValue(change.value)}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {mappedEntries.length > 0 && (
                  <div style={{ background: '#f6ffed', padding: '6px 10px', borderRadius: 6, fontSize: 12 }}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                      {t('Synced columns')}
                    </Typography.Text>
                    {mappedEntries.map(([col, val]) => (
                      <div key={`${row.id}-col-${col}`}>
                        <code>{col}</code> = <strong>{formatOcrValue(val)}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {row.action !== 'saveDraft' && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Space size={6} wrap>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {t('Callback')}:
                      </Typography.Text>
                      <Tag
                        color={
                          row.callbackStatus === 'error'
                            ? 'error'
                            : row.callbackStatus && row.callbackStatus !== 'skipped'
                              ? 'success'
                              : 'default'
                        }
                      >
                        {row.callbackStatus || 'skipped'}
                      </Tag>
                    </Space>
                    {canReplay && (
                      <Button
                        size="small"
                        icon={<SendOutlined />}
                        loading={replay.loading}
                        onClick={() => replay.run(row.id)}
                      >
                        {t('Replay callback')}
                      </Button>
                    )}
                  </div>
                )}
              </Space>
            </List.Item>
          );
        }}
      />
    </Drawer>
  );
}
