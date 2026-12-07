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
import type { TestRunVerdict } from '../types';

export function renderVerdictTag(verdict?: TestRunVerdict | string | null): React.ReactNode {
  switch (verdict) {
    case 'passed':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          PASSED
        </Tag>
      );
    case 'diff_mismatch':
      return (
        <Tag color="warning" icon={<ExclamationCircleOutlined />}>
          DIFF MISMATCH
        </Tag>
      );
    case 'failed':
    case 'error':
      return (
        <Tag color="error" icon={<CloseCircleOutlined />}>
          {String(verdict).toUpperCase()}
        </Tag>
      );
    case 'flaky':
      return <Tag color="purple">FLAKY</Tag>;
    case 'skipped':
      return <Tag color="default">SKIPPED</Tag>;
    case 'running':
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          RUNNING
        </Tag>
      );
    case 'canceled':
      return <Tag color="default">CANCELED</Tag>;
    case 'queued':
      return <Tag color="default">QUEUED</Tag>;
    default:
      return <Tag>IDLE</Tag>;
  }
}

export function isRunActive(verdict?: string | null): boolean {
  return verdict === 'queued' || verdict === 'running';
}

export function canRerunFailedRun(verdict?: string | null): boolean {
  return verdict === 'failed' || verdict === 'diff_mismatch';
}
