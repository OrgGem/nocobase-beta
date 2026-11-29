// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import {
  ApartmentOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  FileSearchOutlined,
  NodeIndexOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { Instruction } from '@nocobase/plugin-workflow/client';
import { name, tExpr } from '../locale/namespace';

function ManagedStepFields() {
  const { t } = useTranslation(name);
  return (
    <Typography.Paragraph>{t('Managed internally by Document Understanding Workflow Queue.')}</Typography.Paragraph>
  );
}

export class DuOpPrepareClientInstruction extends Instruction {
  type = 'du-managed-op-prepare';
  title = tExpr('Claim & Prepare Operation');
  description = tExpr('Claim the Document Understanding operation and bind it to the active workflow execution.');
  group = 'workflow-document-understanding';
  icon = (<FileSearchOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class DuOpExecuteClientInstruction extends Instruction {
  type = 'du-managed-op-execute';
  title = tExpr('Execute Document Understanding');
  description = tExpr(
    'Run the configured built-in AI/parser engine or external du-rework gateway with checkpointed replay.',
  );
  group = 'workflow-document-understanding';
  async = true;
  icon = (<RobotOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class DuOpHitlClientInstruction extends Instruction {
  type = 'du-managed-op-hitl';
  title = tExpr('Human-in-the-Loop Gate');
  description = tExpr(
    'Pause execution on WAITING_INPUT until an authorized reviewer approves or resumes the operation.',
  );
  group = 'workflow-document-understanding';
  async = true;
  icon = (<AuditOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class DuOpFinalizeClientInstruction extends Instruction {
  type = 'du-managed-op-finalize';
  title = tExpr('Finalize Envelope & Webhook');
  description = tExpr('Persist output artifacts, ResultEnvelope, unified history, and signed outbound webhooks.');
  group = 'workflow-document-understanding';
  icon = (<CheckCircleOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class DuPipePrepareClientInstruction extends Instruction {
  type = 'du-managed-pipe-prepare';
  title = tExpr('Claim & Prepare Pipeline');
  description = tExpr('Claim the pipeline job and resolve ordered step keys.');
  group = 'workflow-document-understanding';
  icon = (<ApartmentOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return {
      value: key,
      label: title,
      children: [{ value: 'stepKeys', label: tExpr('Pipeline step keys') }],
    };
  }
}

export class DuPipeStepClientInstruction extends Instruction {
  type = 'du-managed-pipe-step';
  title = tExpr('Execute Pipeline Step');
  description = tExpr('Execute one pipeline step with retry, conditional routing, and external webhook resume.');
  group = 'workflow-document-understanding';
  async = true;
  icon = (<NodeIndexOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class DuPipeFinalizeClientInstruction extends Instruction {
  type = 'du-managed-pipe-finalize';
  title = tExpr('Finalize Pipeline Output');
  description = tExpr('Aggregate step checkpoints and apply pipeline outputMapping.');
  group = 'workflow-document-understanding';
  icon = (<CheckCircleOutlined />);
  FieldsetLoader = async () => ({ default: ManagedStepFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export interface DuWorkflowClientRegistry {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: Instruction | { new (): Instruction }): void;
}

export function registerInstructions(workflow: DuWorkflowClientRegistry) {
  workflow.registerInstructionGroup('workflow-document-understanding', {
    key: 'workflow-document-understanding',
    label: tExpr('Document Understanding Queue'),
  });
  workflow.registerInstruction('du-managed-op-prepare', DuOpPrepareClientInstruction);
  workflow.registerInstruction('du-managed-op-execute', DuOpExecuteClientInstruction);
  workflow.registerInstruction('du-managed-op-hitl', DuOpHitlClientInstruction);
  workflow.registerInstruction('du-managed-op-finalize', DuOpFinalizeClientInstruction);
  workflow.registerInstruction('du-managed-pipe-prepare', DuPipePrepareClientInstruction);
  workflow.registerInstruction('du-managed-pipe-step', DuPipeStepClientInstruction);
  workflow.registerInstruction('du-managed-pipe-finalize', DuPipeFinalizeClientInstruction);
}
