// SPDX-License-Identifier: Apache-2.0

export const WORKFLOW_OP_KEY = 'workflow-du-operation-managed';
export const WORKFLOW_PIPE_KEY = 'workflow-du-pipeline-managed';
export const WORKFLOW_MARKER = 'workflowDocumentUnderstanding';

export const DU_WORKFLOW_TYPE_IDS = [
  'ingest',
  'extract',
  'analyze',
  'transform',
  'generate',
  'compare',
  'disbursement',
  'doc-compare',
  'lc-checker',
  'example-review',
  'custom-pipeline',
] as const;

export type DuWorkflowType = (typeof DU_WORKFLOW_TYPE_IDS)[number];

export interface WorkflowTypeLimit {
  maxConcurrency: number;
  maxWorkflows: number;
}

export type WorkflowTypeLimitsMap = Partial<Record<DuWorkflowType, WorkflowTypeLimit>>;

export interface DuWorkflowTypeSpec {
  workflowType: DuWorkflowType;
  kind: 'operation' | 'pipeline';
  defaultWorkflowKey: string;
  title: string;
  defaultMaxConcurrency: number;
  defaultMaxWorkflows: number;
}

export const DU_WORKFLOW_TYPE_SPECS: readonly DuWorkflowTypeSpec[] = [
  {
    workflowType: 'ingest',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-ingest',
    title: 'Document Understanding · Ingest & OCR',
    defaultMaxConcurrency: 5,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'extract',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-extract',
    title: 'Document Understanding · Structured Extract',
    defaultMaxConcurrency: 3,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'analyze',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-analyze',
    title: 'Document Understanding · Document Analyze',
    defaultMaxConcurrency: 3,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'transform',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-transform',
    title: 'Document Understanding · Document Transform',
    defaultMaxConcurrency: 5,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'generate',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-generate',
    title: 'Document Understanding · Document Generate',
    defaultMaxConcurrency: 3,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'compare',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-compare',
    title: 'Document Understanding · Document Compare',
    defaultMaxConcurrency: 3,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'disbursement',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-disbursement',
    title: 'Document Understanding · Credit Disbursement',
    defaultMaxConcurrency: 2,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'doc-compare',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-doc-compare',
    title: 'Document Understanding · Deep Doc Compare',
    defaultMaxConcurrency: 2,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'lc-checker',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-lc-checker',
    title: 'Document Understanding · L/C Checker (UCP 600)',
    defaultMaxConcurrency: 2,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'example-review',
    kind: 'operation',
    defaultWorkflowKey: 'workflow-du-type-example-review',
    title: 'Document Understanding · Multi-Doc Review',
    defaultMaxConcurrency: 2,
    defaultMaxWorkflows: 3,
  },
  {
    workflowType: 'custom-pipeline',
    kind: 'pipeline',
    defaultWorkflowKey: WORKFLOW_PIPE_KEY,
    title: 'Document Understanding · Custom Multi-Step Pipeline',
    defaultMaxConcurrency: 3,
    defaultMaxWorkflows: 5,
  },
];

export function isDuWorkflowType(value: unknown): value is DuWorkflowType {
  return typeof value === 'string' && (DU_WORKFLOW_TYPE_IDS as readonly string[]).includes(value);
}

export function getDuWorkflowTypeSpec(workflowType: DuWorkflowType): DuWorkflowTypeSpec {
  return (
    DU_WORKFLOW_TYPE_SPECS.find((item) => item.workflowType === workflowType) ||
    DU_WORKFLOW_TYPE_SPECS[DU_WORKFLOW_TYPE_SPECS.length - 1]
  );
}

export function getDefaultWorkflowKeyForType(workflowType: DuWorkflowType): string {
  return getDuWorkflowTypeSpec(workflowType).defaultWorkflowKey;
}

export function isManagedDuWorkflowKey(key: unknown): key is string {
  return (
    typeof key === 'string' && (key === WORKFLOW_OP_KEY || key === WORKFLOW_PIPE_KEY || key.startsWith('workflow-du-'))
  );
}

export function resolveEffectiveWorkflowTypeLimits(raw?: unknown): Record<DuWorkflowType, WorkflowTypeLimit> {
  const source = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = {} as Record<DuWorkflowType, WorkflowTypeLimit>;
  for (const spec of DU_WORKFLOW_TYPE_SPECS) {
    const entry = source[spec.workflowType];
    const entryObj =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {};
    const rawConc = Number(entryObj.maxConcurrency);
    const rawWfs = Number(entryObj.maxWorkflows);
    out[spec.workflowType] = {
      maxConcurrency:
        Number.isSafeInteger(rawConc) && rawConc >= 1 && rawConc <= 100 ? rawConc : spec.defaultMaxConcurrency,
      maxWorkflows: Number.isSafeInteger(rawWfs) && rawWfs >= 1 && rawWfs <= 50 ? rawWfs : spec.defaultMaxWorkflows,
    };
  }
  return out;
}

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
