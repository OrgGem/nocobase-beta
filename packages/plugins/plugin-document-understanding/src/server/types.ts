// SPDX-License-Identifier: Apache-2.0

import type {
  CoverageOutcome,
  DocumentInputCoverage,
  DuOperationState,
  OperationProgress,
  OperationView,
  ProblemDetails,
  UsageMetrics,
  WaitState,
} from './contracts/du-contracts';

export type EngineMode = 'builtin' | 'du_rework' | 'hybrid';
export type ProtocolMode = 'builtin_du' | 'du_rework_v1' | 'legacy_rest';

export interface ServiceConfig {
  workflowActors?: Array<{ workflowKey: string; userId: number; roleName: string }>;
  id?: number;
  baseUrl: string;
  authType: 'api_key' | 'bearer' | 'custom_header' | 'none';
  authKey?: string;
  authHeaderName?: string;
  defaultTimeout: number;
  defaultRetries: number;
  pollInterval: number;
  pollTimeout: number;
  webhookSecret?: string;
  engineMode?: EngineMode;
  llmService?: string | null;
  llmModel?: string | null;
  visionLlmService?: string | null;
  visionLlmModel?: string | null;
  maxFileSizeBytes?: number;
  maxFilesPerRequest?: number;
  publicGatewayEnabled?: boolean;
}

export type ClientServiceConfig = Omit<ServiceConfig, 'authKey' | 'webhookSecret'> & {
  hasAuthKey: boolean;
  hasWebhookSecret: boolean;
};

export interface EndpointDef {
  id: number;
  name: string;
  subpath: string;
  method: 'GET' | 'POST' | 'PUT';
  description?: string;
  requestBodySchema?: Record<string, unknown> | null;
  responseSchema?: Record<string, unknown> | null;
  fileInputMode: 'none' | 'multipart' | 'base64';
  fileFieldName?: string;
  maxFiles: number;
  executionMode: 'sync' | 'polling' | 'webhook';
  protocolMode?: ProtocolMode;
  businessId?: string;
  actionName?: string;
  /** Discriminator field name sent in the request body/query (e.g. 'mode'/'type'/'task'/'variant'/'process'). */
  discriminatorField?: string;
  /** Discriminator value for this endpoint (e.g. 'parse', 'invoice', 'disbursement'). */
  discriminatorValue?: string;
  /** When set, the request also appends '?sync=true' (legacy synchronous mode). */
  syncQueryParam?: string;
  /** Extract the async task ID with this path (e.g. 'operationId' or 'name') or regex. */
  taskIdExtractPath?: string;
  /** Regex used to extract the task ID from a string field (e.g. 'operations/([^/]+)'). */
  taskIdExtractRegex?: string;
  pollResultSubpath?: string;
  pollTaskIdField?: string;
  pollResultField?: string;
  pollInterval?: number;
  pollTimeout?: number;
  pollStatusField?: string;
  pollCompletedValue?: string;
  customHeaders?: Record<string, string>;
  enabled: boolean;
}

export interface PipelineStepDef {
  id: number;
  pipelineId: number;
  endpointId: number;
  stepOrder: number;
  name: string;
  inputMapping?: Record<string, unknown>;
  outputAlias?: string;
  condition?: Record<string, unknown> | null;
  onError: 'fail' | 'skip' | 'retry';
  retryCount: number;
  endpoint: EndpointDef;
}

export interface PipelineDef {
  id: number;
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown> | null;
  outputMapping?: Record<string, unknown> | null;
  enabled: boolean;
  steps: PipelineStepDef[];
}

export type JobStatus =
  | 'pending'
  | 'running'
  | 'polling'
  | 'waiting_input'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timeout';

export type JobRunSource = 'public_api' | 'legacy_api' | 'admin_ui' | 'pipeline' | 'workflow' | 'ai_tool';

export type JobTimelineStage =
  | 'ingress'
  | 'rejected_at_gateway'
  | 'workflow_queue'
  | 'input_artifacts'
  | 'document_parse'
  | 'pipeline_step'
  | 'ai_or_gateway_execution'
  | 'human_in_the_loop'
  | 'output_and_webhook';

export interface JobTimelineEvent {
  at: string;
  stage: JobTimelineStage;
  status: 'info' | 'success' | 'warning' | 'error';
  message: string;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

export interface JobState {
  roleName?: string;
  authType?: string;
  credentialFingerprint?: string;
  id: number;
  pipelineId?: number | null;
  source?: JobRunSource;
  tenantId?: string;
  apiKeyPrefix?: string | null;
  correlationId?: string | null;
  businessId?: string | null;
  action?: string | null;
  variant?: string | null;
  engineMode?: EngineMode | null;
  status: JobStatus;
  input: Record<string, unknown>;
  currentStep: number;
  stepResults: Record<string, unknown>;
  finalResult?: unknown;
  error?: string | null;
  warnings?: string[] | null;
  timeline?: JobTimelineEvent[] | null;
  externalTaskIds: Record<string, string>;
  operationId?: string | null;
  workflowKey?: string | null;
  workflowRevisionId?: string | null;
  executionId?: string | null;
  waitState?: WaitState | null;
  usage?: UsageMetrics | null;
  startedAt?: Date | string;
  completedAt?: Date | string | null;
  ownedBy?: string | null;
  leaseExpiresAt?: Date | string | null;
}

export interface ManagedWorkflowRevisionInfo {
  id: number | string;
  key: string;
  enabled: boolean;
  safe: boolean;
}

export interface WorkflowQueueStatus {
  available: boolean;
  pluginEnabled: boolean;
  operationWorkflow: ManagedWorkflowRevisionInfo | null;
  pipelineWorkflow: ManagedWorkflowRevisionInfo | null;
}

export interface CompletedDomainOutcome {
  kind: 'completed';
  outputPayload: Record<string, unknown>;
  extraOutputArtifactIds: string[];
  coverageOutcomes: CoverageOutcome[];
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

export interface WorkflowQueueAdapter {
  getStatus(): Promise<WorkflowQueueStatus>;
  setup(): Promise<WorkflowQueueStatus>;
  prepareOperationDispatch(): Promise<{ workflowKey: string; workflowRevisionId: string }>;
  preparePipelineDispatch(): Promise<{ workflowKey: string; workflowRevisionId: string }>;
  cancelOperationExecution(operationId: string, executionId?: string | null): Promise<void>;
  cancelPipelineExecution(jobId: number, executionId?: string | null): Promise<void>;
  resumeOperationHitl(params: {
    operationId: string;
    executionId?: string | null;
    resumedInput: Record<string, unknown>;
    resumedBy?: string;
    urlPrefix?: string;
  }): Promise<void>;
  onOperationSettled(params: { operationId: string; parentJobId?: number; state: DuOperationState }): Promise<void>;
  resumeExternalWebhook(params: { taskId: string; payload: Record<string, unknown> }): Promise<boolean>;
}

export interface UsageSummaryView {
  from: string;
  to: string;
  totalOperations: number;
  inputTokens: number;
  outputTokens: number;
  costMicrousd: number;
  byBusiness: Array<{
    businessId: string;
    action: string;
    operations: number;
    inputTokens: number;
    outputTokens: number;
    costMicrousd: number;
  }>;
}

export type {
  DocumentInputCoverage,
  DuOperationState,
  OperationProgress,
  OperationView,
  ProblemDetails,
  UsageMetrics,
  WaitState,
};
