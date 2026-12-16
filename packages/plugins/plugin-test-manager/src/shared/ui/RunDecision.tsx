/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Alert, Button, Col, Flex, Row, Tag, Typography, theme } from 'antd';
import React, { useEffect, useState } from 'react';
import { useTestManagerRuntime } from '../runtime-context';
import type { TestRunRecord } from '../types';
import { testSettingsHref, unwrapBody } from './utils';
import { renderVerdictTag } from './verdict';

interface GateSummary {
  id: number;
  testRunId: number;
  tenantId: number;
  pipelineId: number;
  canApprove?: boolean;
  reviewCurrent?: boolean;
  canRerun?: boolean;
  approvalState?: string;
  deployOutcome?: string;
  eventType?: string;
  errorMessage?: string;
}

const approvals: Record<string, string> = {
  pending: 'Awaiting approval',
  approved: 'Approved',
  applying: 'Updating baseline',
  rejected: 'Rejected',
  invalidated: 'Approval expired',
  not_required: 'Not required',
};
const deployments: Record<string, string> = {
  not_applicable: 'Test only',
  pending: 'Awaiting deployment',
  deployed: 'Deployed',
  blocked: 'Blocked',
  failed: 'Deployment failed',
  rolled_back: 'Rolled back',
  ops_intervention_required: 'Ops intervention required',
};

export const RunDecision: React.FC<{ run: TestRunRecord }> = ({ run }) => {
  const { api, t, app } = useTestManagerRuntime();
  const { token } = theme.useToken();
  const [gate, setGate] = useState<GateSummary | null>(null);
  const pipelineId = run.frozenManifest?.pipelineId;
  const linked = Boolean(
    pipelineId || run.triggerSource === 'ci_gate' || (run.ciGateStatus && run.ciGateStatus !== 'none'),
  );
  useEffect(() => {
    if (!linked) return;
    let active = true;
    api
      .request<{ data?: GateSummary[] }>({
        url: 'ciManager:listGateRuns',
        method: 'get',
        params: { testRunId: run.id, pipelineId: pipelineId ?? undefined, limit: 1 },
      })
      .then((resp) => {
        if (!active) return;
        const rows = unwrapBody<GateSummary[]>(resp);
        const match = rows.find(
          (row) =>
            row.testRunId === run.id && row.tenantId === run.tenantId && (!pipelineId || row.pipelineId === pipelineId),
        );
        setGate(match ?? null);
      })
      .catch(() => {
        if (active) setGate(null);
      });
    return () => {
      active = false;
    };
  }, [api, linked, pipelineId, run]);

  const expired =
    gate?.approvalState === 'invalidated' || (gate?.approvalState === 'pending' && gate.reviewCurrent === false);
  const approval = expired ? 'invalidated' : gate?.approvalState;
  const outcome = gate?.deployOutcome;
  const flaky = run.verdictReasonCode === 'FLAKY_RECOVERED' || Boolean(run.summaryMetrics?.flaky);
  const message = expired
    ? t('The release evidence changed. Start a new run before approval.')
    : flaky && gate?.eventType === 'pre_deploy_gate'
      ? t('A clean full suite is required on this build. Retrying individual cases cannot release it.')
      : run.verdictReasonCode === 'ALL_CASES_SKIPPED'
        ? t('All cases were skipped. Check the runner and suite filters.')
        : gate?.errorMessage || run.errorMessage || (flaky ? t('Some cases passed only after a retry.') : '');
  const actionLabel =
    gate?.canRerun && flaky
      ? t('Review full rerun')
      : gate?.canApprove && !expired && !flaky
        ? t('Review in CI Gate')
        : t('Open CI Gate');

  return (
    <>
      <Row
        gutter={[12, 12]}
        style={{ background: token.colorFillQuaternary, borderRadius: token.borderRadiusLG, padding: token.paddingSM }}
      >
        <Col xs={24} sm={8}>
          <Typography.Text type="secondary">{t('Test verdict')}</Typography.Text>
          <Flex gap={4} wrap="wrap">
            {renderVerdictTag(run.verdict)}
            {flaky && renderVerdictTag('flaky')}
          </Flex>
        </Col>
        <Col xs={24} sm={8}>
          <Typography.Text type="secondary">{t('Approval')}</Typography.Text>
          <div>
            <Tag
              color={
                expired ? 'error' : approval === 'pending' ? 'warning' : approval === 'approved' ? 'success' : undefined
              }
            >
              {approval ? t(approvals[approval] || approval) : linked ? '—' : t('Not required')}
            </Tag>
          </div>
        </Col>
        <Col xs={24} sm={8}>
          <Typography.Text type="secondary">{t('Deployment')}</Typography.Text>
          <div>
            <Tag
              color={
                outcome === 'deployed' ? 'success' : outcome === 'failed' || outcome === 'blocked' ? 'error' : undefined
              }
            >
              {outcome ? t(deployments[outcome] || outcome) : linked ? '—' : t('Test only')}
            </Tag>
          </div>
        </Col>
      </Row>
      {(message || linked) && (
        <Alert
          type={
            expired || run.verdict === 'error' || run.verdict === 'failed'
              ? 'error'
              : flaky || approval === 'pending'
                ? 'warning'
                : 'info'
          }
          showIcon
          message={message || t('CI Gate manages approval and deployment for this run.')}
          action={
            linked && (
              <Button
                size="small"
                href={testSettingsHref(
                  'ci-runs',
                  { testRunId: run.id, pipelineId: pipelineId ?? undefined, gateRunId: gate?.id },
                  app,
                )}
              >
                {actionLabel}
              </Button>
            )
          }
        />
      )}
    </>
  );
};
