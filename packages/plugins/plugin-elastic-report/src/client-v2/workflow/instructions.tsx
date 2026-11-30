/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BarChartOutlined } from '@ant-design/icons';
import {
  Instruction,
  NodeDefaultView,
  type FlowNodeModel,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';
import { Form, Input, InputNumber, Select, Space, Tag } from 'antd';
import React from 'react';
import { WORKFLOW_GROUP_KEY, WORKFLOW_INSTRUCTION_TYPE } from '../../shared/constants';
import type { ElasticWorkflowNodeConfig } from '../../shared/types';
import { ReportSelect } from '../components/ReportSelect';
import { tExpr, useT } from '../locale';

export interface WorkflowClientRegistry {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: { new (): Instruction }): void;
}

export function buildElasticReportWorkflowVariables(node: { key: string; title: string }): VariableOption {
  return {
    value: node.key,
    label: node.title,
    children: [
      { value: 'total', label: tExpr('Total Hits') },
      { value: 'metricValue', label: tExpr('Metric Value') },
      { value: 'deltaPercent', label: tExpr('Delta (%)') },
      { value: 'breached', label: tExpr('Threshold Breached') },
      { value: 'topBuckets', label: tExpr('Top Buckets') },
      { value: 'sampleRows', label: tExpr('Sample Rows') },
      { value: 'executedAt', label: tExpr('Executed At') },
    ],
  };
}

export function ElasticReportQueryFieldset() {
  const t = useT();

  return (
    <div>
      <Form.Item name={['config', 'reportId']} label={t('Report')} rules={[{ required: true }]}>
        <ReportSelect />
      </Form.Item>
      <Form.Item name={['config', 'queryOverride']} label={t('KQL / Search Query')}>
        <Input placeholder={t('Search KQL, e.g. status >= 500 AND service: "api"')} />
      </Form.Item>
      <Form.Item name={['config', 'timePreset']} label={t('Time Field')}>
        <Select
          allowClear
          placeholder={t('Auto')}
          options={[
            { label: t('Last 15 minutes'), value: 'last_15m' },
            { label: t('Last 1 hour'), value: 'last_1h' },
            { label: t('Last 24 hours'), value: 'last_24h' },
            { label: t('Last 7 days'), value: 'last_7d' },
            { label: t('Last 30 days'), value: 'last_30d' },
            { label: t('Last 90 days'), value: 'last_90d' },
            { label: t('All time'), value: 'all' },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'thresholdField']} label={t('Threshold Metric')}>
        <Select
          allowClear
          options={[
            { label: t('Total Hits'), value: 'total' },
            { label: t('Metric Value'), value: 'metricValue' },
            { label: t('Delta (%)'), value: 'deltaPercent' },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'thresholdOperator']} label={t('Threshold Operator')}>
        <Select
          allowClear
          options={[
            { label: '>', value: 'gt' },
            { label: '>=', value: 'gte' },
            { label: '<', value: 'lt' },
            { label: '<=', value: 'lte' },
            { label: '=', value: 'eq' },
            { label: '!=', value: 'ne' },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'thresholdValue']} label={t('Threshold Value')}>
        <InputNumber style={{ width: '100%' }} />
      </Form.Item>
    </div>
  );
}

function ElasticReportQueryNodeCard({ data }: { data: FlowNodeModel }) {
  const t = useT();
  const cfg = (data?.config ?? {}) as ElasticWorkflowNodeConfig;
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        cfg.reportId !== undefined ? (
          <Space size={[4, 4]} wrap style={{ marginTop: 4 }}>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {t('Report')} #{String(cfg.reportId)}
            </Tag>
            {cfg.thresholdOperator && cfg.thresholdValue !== undefined && (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                {cfg.thresholdField || 'total'} {cfg.thresholdOperator} {cfg.thresholdValue}
              </Tag>
            )}
          </Space>
        ) : null
      }
    />
  );
}

export function registerElasticReportWorkflowInstructions(workflow: WorkflowClientRegistry): void {
  workflow.registerInstructionGroup(WORKFLOW_GROUP_KEY, {
    key: WORKFLOW_GROUP_KEY,
    label: tExpr('Elastic Report'),
  });

  workflow.registerInstruction(
    WORKFLOW_INSTRUCTION_TYPE,
    class extends Instruction {
      type = WORKFLOW_INSTRUCTION_TYPE;
      title = tExpr('Query Elasticsearch Report');
      description = tExpr(
        'Execute a Saved Elasticsearch Report and evaluate threshold conditions for scheduled alerts or reports.',
      );
      group = WORKFLOW_GROUP_KEY;
      icon = (<BarChartOutlined />);
      ComponentLoader = async () => ({ default: ElasticReportQueryNodeCard });
      FieldsetLoader = async () => ({ default: ElasticReportQueryFieldset });

      useVariables(node: { key: string; title: string }): VariableOption {
        return buildElasticReportWorkflowVariables(node);
      }
    },
  );
}
