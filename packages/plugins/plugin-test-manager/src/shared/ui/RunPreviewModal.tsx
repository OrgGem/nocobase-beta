/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Alert, Button, Flex, List, Modal, Select, Space, Spin, Typography } from 'antd';
import React, { useEffect, useState } from 'react';
import { TEST_MANAGER_RESOURCE } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type { RunScopePreview, TestTenantRecord } from '../types';
import { errorText, unwrapBody } from './utils';

export interface RunScope {
  smokeOnly?: boolean;
  suiteId?: number;
  onlyCaseIds?: number[];
  gitBranch?: string;
  gitCommitSha?: string;
  gitCommitMessage?: string;
  mrIid?: number;
}

interface Props {
  tenant: TestTenantRecord;
  scope: RunScope;
  onClose: () => void;
  onQueued: (runId: number) => void;
}

export const RunPreviewModal: React.FC<Props> = ({ tenant, scope, onClose, onQueued }) => {
  const { api, t } = useTestManagerRuntime();
  const [smokeOnly, setSmokeOnly] = useState(Boolean(scope.smokeOnly));
  const [preview, setPreview] = useState<RunScopePreview | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const fixed = Boolean(scope.suiteId || scope.onlyCaseIds?.length);
  const payload = React.useMemo(
    () => ({ tenantId: tenant.id, ...scope, ...(!fixed ? { smokeOnly } : {}) }),
    [fixed, scope, smokeOnly, tenant.id],
  );

  useEffect(() => {
    let active = true;
    setError('');
    setPreview(null);
    api
      .request<{ data?: RunScopePreview }>({
        url: `${TEST_MANAGER_RESOURCE}:previewRun`,
        method: 'post',
        data: payload,
      })
      .then((resp) => {
        if (active) setPreview(unwrapBody<RunScopePreview>(resp));
      })
      .catch((reason) => {
        if (active) setError(errorText(reason));
      });
    return () => {
      active = false;
    };
  }, [api, payload, refresh]);

  const changedSelection = scope.onlyCaseIds && scope.onlyCaseIds.length !== preview?.caseCount;
  const canRun = Boolean(preview?.scopeDigest && preview.caseCount && !changedSelection && !error);
  const queue = async () => {
    if (!canRun || !preview || submitting) return;
    setSubmitting(true);
    try {
      const resp = await api.request<{ data?: { id: number } }>({
        url: `${TEST_MANAGER_RESOURCE}:triggerRun`,
        method: 'post',
        data: { ...payload, scopeDigest: preview.scopeDigest },
      });
      onQueued(unwrapBody<{ id: number }>(resp).id);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      title={t('New test run')}
      confirmLoading={submitting}
      okText={preview?.caseCount === 1 ? t('Run 1 case') : t('Run {{count}} cases', { count: preview?.caseCount ?? 0 })}
      okButtonProps={{ disabled: !canRun }}
      cancelText={t('Cancel')}
      onOk={queue}
      onCancel={onClose}
      cancelButtonProps={{ disabled: submitting }}
      keyboard={!submitting}
      closable={!submitting}
      maskClosable={!submitting}
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Flex wrap="wrap" gap={8}>
          <Typography.Text strong>{tenant.name}</Typography.Text>
          <Typography.Text code>{scope.gitBranch || tenant.gitBranch || 'HEAD'}</Typography.Text>
          {scope.gitCommitSha && <Typography.Text code>{scope.gitCommitSha.slice(0, 10)}</Typography.Text>}
          <Typography.Text type="secondary">{t('Test only')}</Typography.Text>
        </Flex>
        {!fixed && (
          <Select
            aria-label={t('Run scope')}
            style={{ width: '100%' }}
            value={smokeOnly ? 'smoke' : 'all'}
            disabled={submitting}
            options={[
              { value: 'smoke', label: t('Smoke suites') },
              { value: 'all', label: t('All enabled suites') },
            ]}
            onChange={(next) => {
              setPreview(null);
              setSmokeOnly(next === 'smoke');
            }}
          />
        )}
        <div aria-live="polite">
          {error ? (
            <Alert
              type="error"
              showIcon
              message={error}
              action={
                <Button size="small" onClick={() => setRefresh((n) => n + 1)}>
                  {t('Refresh preview')}
                </Button>
              }
            />
          ) : !preview ? (
            <Spin />
          ) : !preview.caseCount || changedSelection ? (
            <Alert
              type="warning"
              showIcon
              message={
                smokeOnly
                  ? t('No enabled smoke cases. Choose another scope or update the catalog.')
                  : t('Some selected cases are unavailable. Check the catalog before running.')
              }
            />
          ) : (
            <List
              size="small"
              bordered
              style={{ maxHeight: '45vh', overflow: 'auto' }}
              header={t('{{suites}} suite(s), {{cases}} case(s)', {
                suites: preview.suiteCount,
                cases: preview.caseCount,
              })}
              dataSource={preview.suites}
              renderItem={(item) => (
                <List.Item>
                  <List.Item.Meta title={item.name} description={item.runnerMode} />
                  <Typography.Text>
                    {item.caseCount === 1 ? t('1 case') : t('{{count}} cases', { count: item.caseCount })}
                  </Typography.Text>
                </List.Item>
              )}
            />
          )}
        </div>
      </Space>
    </Modal>
  );
};
