/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Alert, Button, Card, Checkbox, Flex, Space, Spin, Tag, Typography, theme } from 'antd';
import React, { useEffect, useState } from 'react';
import { CI_MANAGER_RESOURCE } from '../constants';
import { useWorkflowCiRuntime, type WorkflowCiApiLike } from '../runtime-context';
import type { CiGateRunRecord } from '../types';
import { resolveTestRunHref } from './workflowRoutes';

interface RunEvidence {
  run: {
    id: number;
    tenantId: number;
    gitCommitSha?: string;
    summaryMetrics?: { diffMismatch: number; failed: number; flaky: number };
    frozenManifest?: {
      pipelineId?: number;
      buildRunId?: number;
      qaStackBinding?: { stackId: number };
      expectedServiceImages?: Array<{
        serviceName: string;
        imageRef: string;
        repoDigest?: string;
        imageConfigId?: string;
      }>;
      datasetBaselineVersions?: Record<string, number>;
    };
  };
  results: Array<{
    caseCode: string;
    caseTitle: string;
    status: string;
    datasetId?: number;
    diffReport?: {
      mismatchCount: number;
      mismatches: Array<{ layer: string; path: string; expected: unknown; actual: unknown }>;
    };
  }>;
}

async function readGate(api: WorkflowCiApiLike, gate: CiGateRunRecord) {
  const resp = await api.request<{ data: CiGateRunRecord[] }>({
    url: `${CI_MANAGER_RESOURCE}:listGateRuns`,
    method: 'get',
    params: { gateRunId: gate.id, testRunId: gate.testRunId, pipelineId: gate.pipelineId },
  });
  const [row] = resp.data.data ?? [];
  return row &&
    row.canApprove &&
    row.reviewCurrent &&
    row.id === gate.id &&
    row.tenantId === gate.tenantId &&
    row.testRunId === gate.testRunId &&
    row.pipelineId === gate.pipelineId &&
    row.commitSha === gate.commitSha &&
    row.buildRunId === gate.buildRunId &&
    row.approvalRecord?.originalDiffHash === gate.approvalRecord?.originalDiffHash
    ? row
    : null;
}

function hasCompleteEvidence(gate: CiGateRunRecord, evidence: RunEvidence): boolean {
  const { run, results } = evidence;
  const manifest = run?.frozenManifest;
  if (
    !run ||
    Number(run.id) !== Number(gate.testRunId) ||
    Number(run.tenantId) !== Number(gate.tenantId) ||
    run.gitCommitSha !== gate.commitSha ||
    Number(manifest?.pipelineId) !== Number(gate.pipelineId) ||
    !run.summaryMetrics ||
    run.summaryMetrics.failed ||
    run.summaryMetrics.flaky ||
    !results?.length ||
    results.length !== run.summaryMetrics.diffMismatch
  )
    return false;
  if (
    gate.eventType === 'pre_deploy_gate' &&
    (!gate.reviewTarget?.stackId ||
      !gate.reviewTarget.endpointId ||
      !gate.buildRunId ||
      Number(manifest?.buildRunId) !== Number(gate.buildRunId) ||
      !manifest?.expectedServiceImages?.length)
  )
    return false;
  return results.every(
    ({ datasetId, diffReport, status }) =>
      status === 'diff_mismatch' &&
      datasetId &&
      diffReport?.mismatches?.length &&
      diffReport.mismatches.length === diffReport.mismatchCount,
  );
}

interface Props {
  gate: CiGateRunRecord;
  busy: boolean;
  onApprove: (gate: CiGateRunRecord) => Promise<boolean>;
  onReload: () => void;
}

export function GateReviewPanel({ gate, busy, onApprove, onReload }: Props) {
  const { api, app, t } = useWorkflowCiRuntime();
  const { token } = theme.useToken();
  const [review, setReview] = useState<{ current: CiGateRunRecord; evidence: RunEvidence } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [checking, setChecking] = useState(false);
  const pending = gate.state === 'waiting_approval' && gate.approvalState === 'pending';
  const release = gate.eventType === 'pre_deploy_gate';
  const eligible = pending && gate.canApprove && !!gate.testRunId;
  useEffect(() => {
    if (!eligible) return;
    let stopped = false;
    const load = async () => {
      const [current, resp] = await Promise.all([
        readGate(api, gate),
        api.request<{ data: RunEvidence }>({
          url: 'testManager:listRunCaseResults',
          method: 'get',
          params: { runId: gate.testRunId, onlyProblems: 'true' },
        }),
      ]);
      if (stopped) return;
      const evidence = resp.data.data;
      if (!current || !evidence || !hasCompleteEvidence(current, evidence)) {
        setUnavailable(true);
        return;
      }
      setReview({ current, evidence });
    };
    load().catch(() => {
      if (!stopped) setUnavailable(true);
    });
    return () => {
      stopped = true;
    };
  }, [api, eligible, gate]);

  useEffect(() => {
    if (!review || unavailable || busy || checking) return;
    let stopped = false;
    const timer = setInterval(() => {
      readGate(api, review.current)
        .then((row) => {
          if (!stopped && !row) setUnavailable(true);
        })
        .catch(() => {
          if (!stopped) setUnavailable(true);
        });
    }, 15_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, review, unavailable, busy, checking]);

  const submit = async () => {
    if (!confirmed || checking || busy || !review || unavailable) return;
    setChecking(true);
    try {
      const latest = await readGate(api, review.current);
      if (
        !latest ||
        latest.manualTaskId !== review.current.manualTaskId ||
        JSON.stringify(latest.reviewTarget) !== JSON.stringify(review.current.reviewTarget) ||
        !(await onApprove(latest))
      )
        setUnavailable(true);
    } catch {
      setUnavailable(true);
    } finally {
      setChecking(false);
    }
  };

  const target = review?.current.reviewTarget;
  const manifest = review?.evidence.run.frozenManifest;
  const count = new Set(review?.evidence.results.map((r) => r.datasetId)).size;
  const flaky = gate.verdictReasonCode === 'FLAKY_RECOVERED';
  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      {gate.testRunId && (
        <Typography.Link
          target="_blank"
          rel="noopener noreferrer"
          href={resolveTestRunHref(gate.testRunId, gate.tenantId, app)}
        >
          {t('Open test run #{{id}}', { id: gate.testRunId })}
        </Typography.Link>
      )}
      {flaky && release ? (
        <Alert
          type="warning"
          showIcon
          message={t('Flaky cases require a full rerun on this build. Retrying individual cases cannot release it.')}
        />
      ) : gate.deployOutcome === 'blocked' ? (
        <Alert
          type="error"
          showIcon
          message={t('Release blocked. Review the failed checks before starting a new run.')}
        />
      ) : null}
      {gate.approvalState === 'invalidated' && (
        <Alert type="warning" showIcon message={t('This approval has expired. Open the latest run.')} />
      )}
      {pending && !eligible && (
        <Alert type="info" showIcon message={t('Only assigned reviewers can approve this run.')} />
      )}
      {eligible && !review && !unavailable && <Spin aria-label={t('Loading review')} />}
      {unavailable && (
        <Alert
          type="warning"
          showIcon
          message={t('The review has changed or the full evidence is unavailable. Reload the gate before approving.')}
          action={<Button onClick={onReload}>{t('Refresh')}</Button>}
        />
      )}
      {review && !unavailable && (
        <>
          <Flex vertical gap={6} style={{ overflowWrap: 'anywhere' }}>
            {release && target && (
              <Flex gap={8} wrap="wrap">
                <Typography.Text>{t('Deployment target')}</Typography.Text>
                <Typography.Text strong>{t('Stack #{{id}}', { id: target.stackId })}</Typography.Text>
                <Typography.Text type="secondary">
                  {t('Endpoint ID')} {target.endpointId}
                  {target.instanceId ? ` · ${t('Portainer Instance')} #${target.instanceId}` : null}
                </Typography.Text>
              </Flex>
            )}
            {manifest?.qaStackBinding && (
              <Typography.Text type="secondary">
                {t('QA stack #{{id}}', { id: manifest.qaStackBinding.stackId })}
              </Typography.Text>
            )}
            {manifest?.expectedServiceImages?.length ? (
              <div>
                <Typography.Text strong>{t('Build images')}</Typography.Text>
                {manifest.expectedServiceImages.map((image) => (
                  <div key={image.serviceName}>
                    <Typography.Text code>{image.imageRef}</Typography.Text>{' '}
                    <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {image.repoDigest || image.imageConfigId}
                    </Typography.Text>
                  </div>
                ))}
              </div>
            ) : null}
          </Flex>
          {review.evidence.results.map((result) => (
            <Card
              key={result.caseCode}
              size="small"
              title={
                <Flex wrap="wrap" gap={8}>
                  <Typography.Text code>{result.caseCode}</Typography.Text>
                  <Typography.Text>{result.caseTitle}</Typography.Text>
                  <Tag>
                    {t('Dataset #{{id}}', { id: result.datasetId })} · v
                    {manifest?.datasetBaselineVersions?.[String(result.datasetId)] ?? '—'}
                  </Tag>
                </Flex>
              }
            >
              {result.diffReport?.mismatches.map((diff, index) => (
                <div key={index} style={{ marginBottom: 10 }}>
                  <Typography.Text strong>
                    {diff.layer} · {diff.path}
                  </Typography.Text>
                  <Flex wrap="wrap" gap={12} style={{ marginTop: 6 }}>
                    {(['expected', 'actual'] as const).map((side) => (
                      <Card
                        key={side}
                        size="small"
                        type="inner"
                        style={{
                          flex: '1 1 160px',
                          minWidth: 0,
                          background: side === 'expected' ? token.colorFillQuaternary : token.colorPrimaryBg,
                          borderColor: side === 'expected' ? token.colorBorderSecondary : token.colorPrimaryBorder,
                        }}
                      >
                        <Typography.Text type="secondary">
                          {side === 'expected' ? t('Expected') : t('Actual')}
                        </Typography.Text>
                        <pre
                          style={{
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            margin: '6px 0 0',
                            fontWeight: 600,
                          }}
                        >
                          {JSON.stringify(diff[side], null, 2) ?? '—'}
                        </pre>
                      </Card>
                    ))}
                  </Flex>
                </div>
              ))}
            </Card>
          ))}
          <Alert
            type="warning"
            showIcon
            message={
              release
                ? t('Update {{count}} baselines and start deploying build #{{build}} to stack #{{stack}}.', {
                    count,
                    build: gate.buildRunId,
                    stack: target?.stackId,
                  })
                : t('Update {{count}} baselines. This test-only run will not deploy.', { count })
            }
          />
          <Checkbox checked={confirmed} disabled={checking || busy} onChange={(e) => setConfirmed(e.target.checked)}>
            {t('I reviewed the changes and confirm this action.')}
          </Checkbox>
          <Button type="primary" disabled={!confirmed} loading={checking || busy} onClick={submit}>
            {release ? t('Approve & Promote') : t('Approve baselines only')}
          </Button>
        </>
      )}
    </Space>
  );
}
