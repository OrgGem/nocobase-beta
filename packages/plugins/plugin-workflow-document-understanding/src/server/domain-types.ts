// SPDX-License-Identifier: Apache-2.0

import type { DuWorkflowType, WorkflowTypeLimitsMap } from './templates';

export type DuOperationState =
  | 'PENDING_INGESTION'
  | 'ACCEPTED'
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_CHILDREN'
  | 'WAITING_INPUT'
  | 'RETRY_PENDING'
  | 'CANCEL_REQUESTED'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT';

export interface UsageMetrics {
  inputTokens: number;
  outputTokens: number;
  costMicrousd: number;
  costStatus: string;
  model: string;
  provider?: string;
  measurement?: string;
}

export interface WaitState {
  waitId: string;
  prompt?: string;
  inputSchema?: Record<string, unknown>;
  previewData?: unknown;
  resumedAt?: string;
  resumedBy?: string;
  resumedInput?: Record<string, unknown>;
}

export interface CompletedDomainOutcome {
  kind: 'completed';
  outputPayload: Record<string, unknown>;
  extraOutputArtifactIds: string[];
  coverageOutcomes: Array<Record<string, unknown>>;
  usage: UsageMetrics;
  warnings: string[];
  durationMs: number;
  externalOperationId?: string;
}

export interface WaitingInputDomainOutcome {
  kind: 'waiting_input';
  waitState: WaitState;
  checkpointData: Record<string, unknown>;
  usage: UsageMetrics;
  durationMs: number;
  externalOperationId?: string;
}

export type DomainExecutionOutcome = CompletedDomainOutcome | WaitingInputDomainOutcome;

export type PipelineStepDomainOutcome =
  | {
      kind: 'completed';
      stepKey: string;
      outputAlias: string;
      responsePayload: unknown;
      operationId?: string;
    }
  | {
      kind: 'skipped';
      stepKey: string;
      outputAlias: string;
    }
  | {
      kind: 'waiting_child_op';
      stepKey: string;
      outputAlias: string;
      childOperationId: string;
    }
  | {
      kind: 'waiting_webhook';
      stepKey: string;
      outputAlias: string;
      taskId: string;
    };

export interface ManagedWorkflowRevisionInfo {
  id: number | string;
  key: string;
  enabled: boolean;
  safe: boolean;
}

export interface WorkflowTypeRuntimeSummary {
  workflowType: DuWorkflowType;
  kind: 'operation' | 'pipeline';
  title: string;
  defaultWorkflowKey: string;
  workflowId: number | string | null;
  enabled: boolean;
  safe: boolean;
  workflowCount: number;
  workflowKeys: string[];
  activeRuns: number;
  queuedRuns: number;
  maxConcurrency: number;
  maxWorkflows: number;
}

export interface WorkflowDispatchResult {
  workflowKey: string;
  workflowRevisionId: string;
  workflowType: DuWorkflowType;
  queuedForSlot?: boolean;
  activeCount?: number;
  maxConcurrency?: number;
}

export interface WorkflowQueueStatus {
  available: boolean;
  pluginEnabled: boolean;
  operationWorkflow: ManagedWorkflowRevisionInfo | null;
  pipelineWorkflow: ManagedWorkflowRevisionInfo | null;
  typeWorkflows?: WorkflowTypeRuntimeSummary[];
}

export interface WorkflowQueueAdapter {
  getStatus(): Promise<WorkflowQueueStatus>;
  setup(): Promise<WorkflowQueueStatus>;
  prepareOperationDispatch(options?: {
    workflowType?: DuWorkflowType;
    workflowKey?: string | null;
    bypassConcurrencyGate?: boolean;
  }): Promise<WorkflowDispatchResult>;
  preparePipelineDispatch(options?: {
    workflowType?: DuWorkflowType;
    workflowKey?: string | null;
    bypassConcurrencyGate?: boolean;
  }): Promise<WorkflowDispatchResult>;
  provisionDedicatedWorkflow?(params: {
    workflowType: DuWorkflowType;
    kind: 'operation' | 'pipeline';
    workflowKey?: string;
    title: string;
  }): Promise<{ workflowId: number | string; workflowKey: string; workflowType: DuWorkflowType }>;
  runWithAdmissionLock?<T>(workflowType: DuWorkflowType, fn: () => Promise<T>): Promise<T>;
  dispatchOperationExecution?(params: {
    workflowRevisionId: string;
    rowId: number | string;
    operationId: string;
  }): Promise<void>;
  dispatchPipelineExecution?(params: { workflowRevisionId: string; jobId: number }): Promise<void>;
  drainConcurrencyQueue?(workflowType?: DuWorkflowType): Promise<number>;
  onPipelineJobSettled?(params: { jobId: number; workflowType?: DuWorkflowType | null }): Promise<void>;
  cancelOperationExecution(operationId: string, executionId?: string | null): Promise<void>;
  cancelPipelineExecution(jobId: number, executionId?: string | null): Promise<void>;
  resumeOperationHitl(params: {
    operationId: string;
    executionId?: string | null;
    resumedInput: Record<string, unknown>;
    resumedBy?: string;
    urlPrefix?: string;
  }): Promise<void>;
  onOperationSettled(params: {
    operationId: string;
    parentJobId?: number;
    state: DuOperationState;
    workflowType?: DuWorkflowType | null;
  }): Promise<void>;
  resumeExternalWebhook(params: { taskId: string; payload: Record<string, unknown> }): Promise<boolean>;
}

export interface DomainOperationRecord {
  operationId: string;
  state: DuOperationState;
  workflowType?: DuWorkflowType | null;
  waitState?: WaitState | null;
  usage?: UsageMetrics | null;
  outputPayload?: Record<string, unknown> | null;
  errorProblem?: { detail?: string; title?: string } | null;
}

export interface DomainPrincipalLike {
  tenantId: string;
  roleName: string;
  userId: number;
  kind: string;
}

export interface DocumentUnderstandingDomainService {
  ensureInitialized(): Promise<void>;
  registerWorkflowAdapter(adapter?: WorkflowQueueAdapter): void;
  getConfig(): Promise<{ workflowTypeLimits?: WorkflowTypeLimitsMap }>;
  access: {
    forIdentity(userId: number, roleName: unknown, kind: 'nocobase_user'): Promise<DomainPrincipalLike>;
    applyDefaults(principal: DomainPrincipalLike, input: Record<string, unknown>): Record<string, unknown>;
  };
  orchestrator: {
    getOperationRecordOrThrow(tenantId: string, operationId: string): Promise<DomainOperationRecord>;
    markOperationRunning(operationId: string, executionId: string): Promise<void>;
    executeOperationDomain(params: {
      operationId: string;
      resumedInput?: Record<string, unknown>;
      checkpointData?: Record<string, unknown>;
      signal?: AbortSignal;
    }): Promise<DomainExecutionOutcome>;
    markOperationWaitingInput(params: {
      operationId: string;
      outcome: WaitingInputDomainOutcome;
      urlPrefix?: string;
    }): Promise<void>;
    finalizeOperationCompleted(params: {
      operationId: string;
      outcome: CompletedDomainOutcome;
      urlPrefix?: string;
    }): Promise<void>;
    finalizeOperationFailed(params: {
      operationId: string;
      error: unknown;
      durationMs?: number;
      urlPrefix?: string;
    }): Promise<void>;
    cancelOperation(tenantId: string, operationId: string): Promise<unknown>;
    resumeOperation(params: {
      tenantId: string;
      operationId: string;
      waitId?: string;
      expectedStateVersion?: number;
      input: Record<string, unknown>;
      resumedBy?: string;
      principal?: DomainPrincipalLike;
      urlPrefix?: string;
    }): Promise<unknown>;
  };
  pipelineExecutor: {
    preparePipelineJob(jobId: number, executionId: string): Promise<{ stepKeys: string[]; pipelineName: string }>;
    loadPipelineContext(jobId: number): Promise<{ stepResults: Record<string, unknown> }>;
    executePipelineStepDomain(params: {
      jobId: number;
      stepKey: string;
      signal?: AbortSignal;
    }): Promise<PipelineStepDomainOutcome>;
    finalizePipelineJob(jobId: number): Promise<Record<string, unknown>>;
    failPipelineJob(jobId: number, errorMessage: string, cancelled?: boolean): Promise<void>;
  };
}
