/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  CloudUploadOutlined,
  CommentOutlined,
  ContainerOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { Instruction, NodeDefaultView } from '@nocobase/plugin-workflow/client-v2';
import { Alert, Form, Input } from 'antd';
import React from 'react';
import { CI_INSTRUCTIONS, CI_WORKFLOW_GROUP_KEY } from '../shared/constants';
import { tExpr, useT } from './locale';

function makeCiStageFieldset(descriptionKey: string): React.FC {
  const StageFieldset: React.FC = () => {
    const t = useT();
    return (
      <>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} message={t(descriptionKey)} />
        <Form.Item name={['config', 'gateRunId']} label={t('CI Gate Run ID (optional override)')}>
          <Input placeholder="{{$context.data.id}}" />
        </Form.Item>
      </>
    );
  };
  return StageFieldset;
}

export class CiDispatchRunInstructionV2 extends Instruction {
  title = tExpr('Dispatch CI Test Run & Ephemeral Container');
  type = CI_INSTRUCTIONS.dispatchRun;
  group = CI_WORKFLOW_GROUP_KEY;
  icon = (<ContainerOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeCiStageFieldset(
      'Publishes pending Git commit status, enqueues an isolated Test Manager run, and optionally launches a one-shot ephemeral container.',
    ),
  });
}

export class CiAiTriageInstructionV2 extends Instruction {
  title = tExpr('AI Failure Triage & Agent Loop');
  type = CI_INSTRUCTIONS.aiTriage;
  group = CI_WORKFLOW_GROUP_KEY;
  icon = (<RobotOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeCiStageFieldset(
      'Classifies failed or mismatched CI runs (code regression vs baseline change vs infra flake) and optionally triggers Agent Orchestrator.',
    ),
  });
}

export class CiPublishGitFeedbackInstructionV2 extends Instruction {
  title = tExpr('Publish Git Commit Status & Sticky PR Comment');
  type = CI_INSTRUCTIONS.publishGitFeedback;
  group = CI_WORKFLOW_GROUP_KEY;
  icon = (<CommentOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeCiStageFieldset(
      'Updates GitHub/GitLab commit status, upserts a sticky Markdown summary comment on the PR/MR, and enriches pending AI Git Reviews.',
    ),
  });
}

export class CiWaitApprovalInstructionV2 extends Instruction {
  title = tExpr('Await Authorized QA Baseline Approval');
  type = CI_INSTRUCTIONS.waitApproval;
  group = CI_WORKFLOW_GROUP_KEY;
  icon = (<SafetyCertificateOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeCiStageFieldset(
      'Pauses execution on pure baseline diff mismatches until an authorized user in gateApproverIds approves the baseline.',
    ),
  });
}

export class CiPromoteDeployInstructionV2 extends Instruction {
  title = tExpr('Enforce CI Quality Gate & Promote Runtime Stack');
  type = CI_INSTRUCTIONS.promoteDeploy;
  group = CI_WORKFLOW_GROUP_KEY;
  icon = (<CloudUploadOutlined />);
  Component = NodeDefaultView;
  FieldsetLoader = async () => ({
    default: makeCiStageFieldset(
      'Promotes the verified build tag to the runtime Portainer stack when tests pass, or blocks/awaits baseline approval on failure.',
    ),
  });
}

export interface WorkflowRegistryV2Like {
  registerInstruction?: (type: string, ctor: typeof Instruction) => void;
  instructions?: { register?: (type: string, instance: Instruction) => void };
}

export function registerWorkflowCiInstructionsV2(workflow: WorkflowRegistryV2Like): void {
  const entries: Array<[string, typeof Instruction]> = [
    [CI_INSTRUCTIONS.dispatchRun, CiDispatchRunInstructionV2],
    [CI_INSTRUCTIONS.aiTriage, CiAiTriageInstructionV2],
    [CI_INSTRUCTIONS.publishGitFeedback, CiPublishGitFeedbackInstructionV2],
    [CI_INSTRUCTIONS.waitApproval, CiWaitApprovalInstructionV2],
    [CI_INSTRUCTIONS.promoteDeploy, CiPromoteDeployInstructionV2],
  ];

  for (const [type, Ctor] of entries) {
    if (typeof workflow.registerInstruction === 'function') {
      workflow.registerInstruction(type, Ctor);
    } else {
      workflow.instructions?.register?.(type, new Ctor());
    }
  }
}
