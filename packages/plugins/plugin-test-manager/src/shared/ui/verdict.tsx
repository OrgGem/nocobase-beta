/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined, SyncOutlined } from '@ant-design/icons';
import { Tag } from 'antd';
import React from 'react';
import { useOptionalTestManagerRuntime } from '../runtime-context';
import type { TestRunVerdict } from '../types';

export function renderVerdictTag(verdict?: TestRunVerdict | string | null): React.ReactNode {
  return <VerdictTag verdict={verdict} />;
}

const VerdictTag: React.FC<{ verdict?: string | null }> = ({ verdict }) => {
  const runtime = useOptionalTestManagerRuntime();
  const t = runtime?.t ?? ((key: string) => key);
  switch (verdict) {
    case 'passed':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {t('PASSED')}
        </Tag>
      );
    case 'diff_mismatch':
      return (
        <Tag color="warning" icon={<ExclamationCircleOutlined />}>
          {t('DIFF MISMATCH')}
        </Tag>
      );
    case 'failed':
    case 'error':
      return (
        <Tag color="error" icon={<CloseCircleOutlined />}>
          {verdict === 'failed' ? t('FAILED') : t('ERROR')}
        </Tag>
      );
    case 'flaky':
      return <Tag color="purple">{t('FLAKY')}</Tag>;
    case 'skipped':
      return <Tag color="default">{t('SKIPPED')}</Tag>;
    case 'running':
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          {t('RUNNING')}
        </Tag>
      );
    case 'canceled':
      return <Tag color="default">{t('CANCELED')}</Tag>;
    case 'queued':
      return <Tag color="default">{t('QUEUED')}</Tag>;
    default:
      return <Tag>{t('IDLE')}</Tag>;
  }
};

export function isRunActive(verdict?: string | null): boolean {
  return verdict === 'queued' || verdict === 'running';
}

export function canRerunFailedRun(verdict?: string | null): boolean {
  return verdict === 'failed' || verdict === 'diff_mismatch';
}
