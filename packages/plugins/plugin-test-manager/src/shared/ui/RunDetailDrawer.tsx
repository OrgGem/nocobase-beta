/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ExportOutlined, RetweetOutlined, StopOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Collapse, Descriptions, Drawer, Flex, Popconfirm, Space, Tag, Typography } from 'antd';
import React from 'react';
import { useTestManagerRuntime } from '../runtime-context';
import type { TestRunRecord } from '../types';
import { N8nExecutionEmbedCard, extractN8nExecutionRef } from './N8nExecutionEmbedCard';
import { RunDecision } from './RunDecision';
import { TestDiffInspectorView } from './TestDiffInspectorView';
import { formatDateTime, formatDuration, resolveWorkflowCanvasHref, resolveWorkflowExecutionHref } from './utils';
import { canRerunFailedRun, isRunActive } from './verdict';

export interface RunDetailDrawerProps {
  run: TestRunRecord | null;
  tenantKey?: string;
  inline?: boolean;
  busy?: string | null;
  onClose: () => void;
  onCancelRun: (run: TestRunRecord) => void;
  onRerunFailed: (run: TestRunRecord) => void;
}

export const RunDetailDrawer: React.FC<RunDetailDrawerProps> = ({
  run,
  tenantKey,
  inline,
  busy,
  onClose,
  onCancelRun,
  onRerunFailed,
}) => {
  const { t, app } = useTestManagerRuntime();
  if (!run) return <Drawer open={false} onClose={onClose} />;
  const m = run.summaryMetrics;
  const n8nRef = extractN8nExecutionRef(run, null);

  const title = (
    <Space wrap style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
      <span>{t('Run #{{id}}', { id: run.id })}</span>
      {run.gitCommitMessage && <Typography.Text>{run.gitCommitMessage.split('\n')[0]}</Typography.Text>}
    </Space>
  );
  const actions = (
    <Space wrap>
      {isRunActive(run.verdict) ? (
        <Popconfirm title={t('Cancel this run?')} onConfirm={() => onCancelRun(run)}>
          <Button danger icon={<StopOutlined />} loading={busy === `cancel-${run.id}`}>
            {t('Cancel run')}
          </Button>
        </Popconfirm>
      ) : null}
      {canRerunFailedRun(run.verdict) && !(run.frozenManifest?.pipelineId && run.verdict === 'diff_mismatch') ? (
        <Button icon={<RetweetOutlined />} loading={busy === `rerun-${run.id}`} onClick={() => onRerunFailed(run)}>
          {t('Re-run Failed Cases')}
        </Button>
      ) : null}
    </Space>
  );
  const metadata = (
    <Descriptions size="small" bordered column={{ xs: 1, md: 2, lg: 3 }}>
      {run.verdictReasonCode && <Descriptions.Item label={t('Reason')}>{run.verdictReasonCode}</Descriptions.Item>}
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
  );
  const build = run.frozenManifest?.buildRunId || run.portainerPipelineRunId;
  const content = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Flex align="center" gap={8} wrap="wrap">
        <Typography.Text code>{run.gitBranch || '—'}</Typography.Text>
        {run.gitCommitSha && (
          <Typography.Text code copyable={{ text: run.gitCommitSha }}>
            {run.gitCommitSha.slice(0, 10)}
          </Typography.Text>
        )}
        {build && <Tag>{t('Build #{{id}}', { id: build })}</Tag>}
        <Typography.Text type="secondary">{formatDateTime(run.startedAt || run.createdAt)}</Typography.Text>
      </Flex>
      <RunDecision key={`decision-${run.id}`} run={run} />
      {m && (
        <Flex gap={8} wrap="wrap" align="center">
          <Typography.Text strong>{t('{{count}} cases', { count: m.total })}</Typography.Text>
          <Tag color="success">
            {m.passed} {t('Passed first try')}
          </Tag>
          <Tag color="purple">
            {m.flaky} {t('flaky')}
          </Tag>
          <Tag color="error">
            {m.failed} {t('Failed')}
          </Tag>
          <Tag color="warning">
            {m.diffMismatch} {t('Diff Mismatches')}
          </Tag>
          <Tag>
            {m.skipped} {t('Skipped')}
          </Tag>
          <Typography.Text type="secondary">
            {t('Pass Rate')} {m.passRate == null ? '—' : `${m.passRate}%`}
          </Typography.Text>
        </Flex>
      )}
      {inline ? (
        <Collapse size="small" items={[{ key: 'metadata', label: t('Execution details'), children: metadata }]} />
      ) : (
        metadata
      )}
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

      {tenantKey && (
        <TestDiffInspectorView
          key={`results-${run.id}`}
          tenantKey={tenantKey}
          tenantId={run.tenantId}
          runId={run.id}
          refreshKey={run.updatedAt || run.stage}
        />
      )}
      {n8nRef && <N8nExecutionEmbedCard reference={n8nRef} height={440} />}
    </Space>
  );
  if (inline) {
    return (
      <Card
        size="small"
        title={
          <Flex gap={8} wrap="wrap" align="center" justify="space-between">
            {title}
            {actions}
          </Flex>
        }
      >
        {content}
      </Card>
    );
  }
  return (
    <Drawer open width="min(1200px, 92vw)" onClose={onClose} title={title} extra={actions}>
      {content}
    </Drawer>
  );
};
