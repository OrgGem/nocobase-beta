// SPDX-License-Identifier: Apache-2.0

export const WORKFLOW_OP_KEY = 'workflow-du-operation-managed';
export const WORKFLOW_PIPE_KEY = 'workflow-du-pipeline-managed';
export const WORKFLOW_MARKER = 'workflowDocumentUnderstanding';

export interface TemplateNode {
  key: string;
  type: string;
  title: string;
  branchIndex?: number | null;
  config: Record<string, unknown>;
}

export function buildOperationTemplate(): TemplateNode[] {
  return [
    {
      key: 'du_op_prepare',
      type: 'du-managed-op-prepare',
      title: 'Claim & Prepare Operation',
      config: {},
    },
    {
      key: 'du_op_execute',
      type: 'du-managed-op-execute',
      title: 'Execute Document Understanding',
      config: {},
    },
    {
      key: 'du_op_hitl',
      type: 'du-managed-op-hitl',
      title: 'Human-in-the-Loop Gate',
      config: {},
    },
    {
      key: 'du_op_finalize',
      type: 'du-managed-op-finalize',
      title: 'Finalize Envelope & Webhook',
      config: {},
    },
  ];
}

export function buildPipelineTemplate(): TemplateNode[] {
  return [
    {
      key: 'du_pipe_prepare',
      type: 'du-managed-pipe-prepare',
      title: 'Claim & Prepare Pipeline',
      config: {},
    },
    {
      key: 'du_pipe_loop',
      type: 'loop',
      title: 'Iterate Pipeline Steps',
      config: {
        target: '{{$jobsMapByNodeKey.du_pipe_prepare.stepKeys}}',
      },
    },
    {
      key: 'du_pipe_step',
      type: 'du-managed-pipe-step',
      title: 'Execute Pipeline Step',
      branchIndex: 0,
      config: {
        stepKey: '{{$scopes.du_pipe_loop.item}}',
      },
    },
    {
      key: 'du_pipe_finalize',
      type: 'du-managed-pipe-finalize',
      title: 'Finalize Pipeline Output',
      config: {},
    },
  ];
}
