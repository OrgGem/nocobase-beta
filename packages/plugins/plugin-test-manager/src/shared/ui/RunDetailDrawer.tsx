/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ExportOutlined, RetweetOutlined, StopOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Descriptions, Drawer, Popconfirm, Row, Space, Statistic, Tag, Typography } from 'antd';
import React from 'react';
import { useTestManagerRuntime } from '../runtime-context';
import type { TestRunRecord } from '../types';
import { N8nExecutionEmbedCard, extractN8nExecutionRef } from './N8nExecutionEmbedCard';
import { TestDiffInspectorView } from './TestDiffInspectorView';
import { formatDateTime, formatDuration, resolveWorkflowCanvasHref, resolveWorkflowExecutionHref } from './utils';
import { canRerunFailedRun, isRunActive, renderVerdictTag } from './verdict';

export interface RunDetailDrawerProps {
  run: TestRunRecord | null;
  tenantKey?: string;
  busy?: string | null;
  onClose: () => void;
  onCancelRun: (run: TestRunRecord) => void;
  onRerunFailed: (run: TestRunRecord) => void;
}

export const RunDetailDrawer: React.FC<RunDetailDrawerProps> = ({
  run,
  tenantKey,
  busy,
  onClose,
  onCancelRun,
  onRerunFailed,
}) => {
  const { t, app } = useTestManagerRuntime();
  if (!run) return <Drawer open={false} onClose={onClose} />;
  const m = run.summaryMetrics;
  const n8nRef = extractN8nExecutionRef(run, null);

  return (
    <Drawer
      open
      width="min(1200px, 92vw)"
      onClose={onClose}
      title={
        <Space wrap>
          <span>{t('Run #{{id}}', { id: run.id })}</span>
          {renderVerdictTag(run.verdict)}
          {run.verdictReasonCode ? <Tag>{run.verdictReasonCode}</Tag> : null}
        </Space>
      }
      extra={
        <Space>
          {isRunActive(run.verdict) ? (
            <Popconfirm title={t('Cancel this run?')} onConfirm={() => onCancelRun(run)}>
              <Button danger icon={<StopOutlined />} loading={busy === `cancel-${run.id}`}>
                {t('Cancel run')}
              </Button>
            </Popconfirm>
          ) : null}
          {canRerunFailedRun(run.verdict) ? (
            <Button icon={<RetweetOutlined />} loading={busy === `rerun-${run.id}`} onClick={() => onRerunFailed(run)}>
              {t('Re-run Failed Cases')}
            </Button>
          ) : null}
        </Space>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {m ? (
          <Row gutter={[16, 16]}>
            <Col xs={12} md={4}>
              <Statistic title={t('Total')} value={m.total} />
            </Col>
            <Col xs={12} md={4}>
              <Statistic title={t('Passed')} value={m.passed} valueStyle={{ color: '#52c41a' }} />
            </Col>
            <Col xs={12} md={4}>
              <Statistic
                title={t('Failed')}
                value={m.failed}
                valueStyle={{ color: m.failed ? '#ff4d4f' : undefined }}
              />
            </Col>
            <Col xs={12} md={4}>
              <Statistic title={t('Diff Mismatches')} value={m.diffMismatch} />
            </Col>
            <Col xs={12} md={4}>
              <Statistic title={t('Flaky Cases')} value={m.flaky} />
            </Col>
            <Col xs={12} md={4}>
              <Statistic
                title={t('Pass Rate')}
                value={m.passRate ?? '—'}
                suffix={m.passRate != null ? '%' : undefined}
              />
            </Col>
          </Row>
        ) : null}

        {run.errorMessage ? <Alert type="error" showIcon message={run.errorMessage} /> : null}
        {run.aiTriageSummary ? (
          <Alert
            type={run.aiTriageSummary.classification === 'baseline_change' ? 'warning' : 'info'}
            showIcon
            message={`${t('AI Failure Triage')}: ${run.aiTriageSummary.classification} (${Math.round(
              run.aiTriageSummary.confidence * 100,
            )}%)`}
            description={
              <Space direction="vertical" size={2}>
                <Typography.Text>{run.aiTriageSummary.rootCause}</Typography.Text>
                <Typography.Text type="secondary">{run.aiTriageSummary.suggestedAction}</Typography.Text>
              </Space>
            }
          />
        ) : null}

        <Descriptions size="small" bordered column={{ xs: 1, md: 2, lg: 3 }}>
          <Descriptions.Item label={t('Stage')}>
            <Tag>{run.stage}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('Trigger')}>
            <Tag color="blue">{run.triggerSource}</Tag>
            {run.triggeredByUser ? <Typography.Text type="secondary">{run.triggeredByUser}</Typography.Text> : null}
          </Descriptions.Item>
          <Descriptions.Item label={t('Git Branch')}>
            <Typography.Text code>{run.gitBranch || '-'}</Typography.Text>
            {run.mrIid ? <Tag color="purple">!{run.mrIid}</Tag> : null}
          </Descriptions.Item>
          <Descriptions.Item label={t('Git Commit')}>
            {run.gitCommitSha ? (
              <Typography.Text code copyable={{ text: run.gitCommitSha }}>
                {run.gitCommitSha.slice(0, 10)}
              </Typography.Text>
            ) : (
              '-'
            )}
          </Descriptions.Item>
          <Descriptions.Item label={t('Commit Message')} span={2}>
            {run.gitCommitMessage || '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('Started')}>{formatDateTime(run.startedAt || run.createdAt)}</Descriptions.Item>
          <Descriptions.Item label={t('Finished')}>{formatDateTime(run.finishedAt)}</Descriptions.Item>
          <Descriptions.Item label={t('Duration')}>{formatDuration(run.durationMs ?? m?.durationMs)}</Descriptions.Item>
          <Descriptions.Item label={t('Runner Workflow')}>
            {run.workflowId ? (
              <Typography.Link
                href={resolveWorkflowCanvasHref(run.workflowId, app)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExportOutlined /> {run.workflowKey || `#${run.workflowId}`}
              </Typography.Link>
            ) : (
              run.workflowKey || '-'
            )}
          </Descriptions.Item>
          {run.executionId != null ? (
            <Descriptions.Item label={t('Workflow Execution')}>
              <Typography.Link
                href={resolveWorkflowExecutionHref(run.executionId, app)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExportOutlined /> #{run.executionId}
              </Typography.Link>
            </Descriptions.Item>
          ) : null}
          <Descriptions.Item label={t('Report Format')}>{run.reportFormat || '-'}</Descriptions.Item>
          <Descriptions.Item label={t('Retry')}>
            {run.retryAttempt ?? 0}
            {run.parentRunId ? ` · ${t('Parent run')} #${run.parentRunId}` : ''}
          </Descriptions.Item>
          {run.ephemeralSchemaName ? (
            <Descriptions.Item label={t('Ephemeral Schema')}>
              <Tag color="geekblue">{run.ephemeralSchemaName}</Tag>
            </Descriptions.Item>
          ) : null}
          {run.onlyCaseIds?.length ? (
            <Descriptions.Item label={t('Selected cases')}>{run.onlyCaseIds.length}</Descriptions.Item>
          ) : null}
        </Descriptions>

        {n8nRef ? <N8nExecutionEmbedCard reference={n8nRef} height={440} /> : null}

        {tenantKey ? <TestDiffInspectorView tenantKey={tenantKey} runId={run.id} /> : null}
      </Space>
    </Drawer>
  );
};
