/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  DatabaseOutlined,
  DiffOutlined,
  ExperimentOutlined,
  PlayCircleOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { Instruction, NodeDefaultView } from '@nocobase/plugin-workflow/client-v2';
import { Alert, Checkbox, Form, Input, Select } from 'antd';
import React from 'react';
import { WORKFLOW_GROUP_KEY, WORKFLOW_INSTRUCTION_TYPE, WORKFLOW_STAGE_INSTRUCTIONS } from '../shared/constants';
import { tExpr, useT } from './locale';

function makeStageNote(descriptionKey: string): React.FC {
  const NoteComponent: React.FC = () => {
    const t = useT();
    return <Alert type="info" showIcon message={t(descriptionKey)} />;
  };
  return NoteComponent;
}

export const SubmitResultsFieldsetV2: React.FC = () => {
  const t = useT();
  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={t(
          'Forwards API / workflow execution output back to Test Manager to evaluate Expected Output & PostgreSQL State Diff.',
        )}
      />
      <Form.Item name={['config', 'runId']} label={t('Test Run ID')} initialValue="{{$context.data.runId}}">
        <Input placeholder="{{$context.data.runId}}" />
      </Form.Item>
      <Form.Item name={['config', 'caseCode']} label={t('Case Code (optional single-case override)')}>
        <Input placeholder="TC-API-01" />
      </Form.Item>
      <Form.Item name={['config', 'status']} label={t('Execution Status')} initialValue="passed">
        <Select
          options={[
            { label: 'passed', value: 'passed' },
            { label: 'failed', value: 'failed' },
            { label: 'flaky', value: 'flaky' },
            { label: 'skipped', value: 'skipped' },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'actualOutput']} label={t('Actual Output JSON / Workflow Variable')}>
        <Input.TextArea rows={3} placeholder='{{$jobsMapByNodeKey.http_request_node}} or {"ok":true}' />
      </Form.Item>
      <Form.Item name={['config', 'format']} label={t('Report Format')} initialValue="auto">
        <Select
          options={[
            { label: 'Auto-detect (Native / CTRF / Playwright / JUnit XML)', value: 'auto' },
            { label: 'Native Cases Array', value: 'native' },
            { label: 'CTRF JSON Report', value: 'ctrf' },
            { label: 'Playwright JSON Report', value: 'playwright_json' },
            { label: 'JUnit XML Report', value: 'junit_xml' },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'cases']} label={t('Batch Cases JSON Array (optional)')}>
        <Input.TextArea rows={3} placeholder='[{"caseCode":"TC-01","status":"passed","actualOutput":{"ok":true}}]' />
      </Form.Item>
      <Form.Item name={['config', 'report']} label={t('Standard CI Report JSON / XML Payload (optional)')}>
        <Input.TextArea rows={3} placeholder="{{$jobsMapByNodeKey.sandbox_or_http.result}}" />
      </Form.Item>
      <Form.Item name={['config', 'finished']} valuePropName="checked" initialValue={true}>
        <Checkbox>{t('Finalize run and trigger Diff Engine')}</Checkbox>
      </Form.Item>
    </>
  );
};

export class TestPrepareEnvInstructionV2 extends Instruction {
  title = tExpr('Prepare Tenant Schema & Seed');
  type = WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv;
  group = WORKFLOW_GROUP_KEY;
  icon = (<DatabaseOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeStageNote('Initializes or seeds the isolated PostgreSQL schema for the queued Test Tenant run.'),
  });
}

export class TestDispatchCasesInstructionV2 extends Instruction {
  title = tExpr('Dispatch to Runner Workflow / Webhook / Portainer');
  type = WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases;
  group = WORKFLOW_GROUP_KEY;
  icon = (<PlayCircleOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeStageNote(
      'Builds the Run Manifest and triggers the configured NocoBase Runner Workflow, Outbound Webhook, or Portainer Stack without executing tests inside this plugin.',
    ),
  });
}

export class TestEvaluateDiffInstructionV2 extends Instruction {
  title = tExpr('Evaluate Output & Postgres Diff');
  type = WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff;
  group = WORKFLOW_GROUP_KEY;
  icon = (<DiffOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeStageNote(
      'Captures actual PostgreSQL rows from the tenant schema and evaluates multi-layer output, DB, and UI diffs.',
    ),
  });
}

export class TestSubmitResultsInstructionV2 extends Instruction {
  title = tExpr('Submit Test Results to Test Manager');
  type = WORKFLOW_STAGE_INSTRUCTIONS.submitResults;
  group = WORKFLOW_GROUP_KEY;
  icon = (<SendOutlined />);
  Component = NodeDefaultView;
  createDefaultConfig() {
    return {
      runId: '{{$context.data.runId}}',
      status: 'passed',
      finished: true,
    };
  }
  FieldsetLoader = async () => ({
    default: SubmitResultsFieldsetV2,
  });
}

export class TestRunInstructionV2 extends Instruction {
  title = tExpr('Execute Test Run');
  type = WORKFLOW_INSTRUCTION_TYPE;
  group = WORKFLOW_GROUP_KEY;
  icon = (<ExperimentOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeStageNote('Legacy single-node Test Manager runner kept for v0.1 workflow compatibility.'),
  });
}

export interface WorkflowRegistryV2Like {
  registerInstruction?: (type: string, ctor: typeof Instruction) => void;
  instructions?: { register?: (type: string, instance: Instruction) => void };
}

export function registerTestWorkflowInstructionV2(workflow: WorkflowRegistryV2Like): void {
  const entries: Array<[string, typeof Instruction]> = [
    [WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv, TestPrepareEnvInstructionV2],
    [WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases, TestDispatchCasesInstructionV2],
    [WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff, TestEvaluateDiffInstructionV2],
    [WORKFLOW_STAGE_INSTRUCTIONS.submitResults, TestSubmitResultsInstructionV2],
    [WORKFLOW_INSTRUCTION_TYPE, TestRunInstructionV2],
  ];

  for (const [type, Ctor] of entries) {
    if (typeof workflow.registerInstruction === 'function') {
      workflow.registerInstruction(type, Ctor);
    } else {
      workflow.instructions?.register?.(type, new Ctor());
    }
  }
}
