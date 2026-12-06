// SPDX-License-Identifier: Apache-2.0

export type {
  ServiceConfig,
  ClientServiceConfig,
  EndpointDef,
  PipelineStepDef,
  PipelineDef,
  JobState,
  JobStatus,
  JobRunSource,
  JobTimelineStage,
  JobTimelineEvent,
  EngineMode,
  ProtocolMode,
  LlmDocumentDeliveryMode,
  ExternalOcrProvider,
  ExternalOcrRequest,
  ExternalOcrResult,
  OperationView,
  UsageSummaryView,
  UsageMetrics,
  WaitState,
  DocumentInputCoverage,
  DuOperationState,
  DuWorkflowType,
  WorkflowTypeLimit,
  WorkflowTypeLimitsMap,
  WorkflowTypeRuntimeSummary,
  WorkflowQueueStatus,
  ManagedWorkflowRevisionInfo,
} from '../server/types';

export {
  DU_WORKFLOW_TYPE_SPECS,
  getDefaultWorkflowKeyForType,
  resolveEffectiveWorkflowTypeLimits,
} from '../server/contracts/du-contracts';

export interface ApiEnvelope<T> {
  data?: {
    data?: T;
    meta?: { count?: number };
  };
}

export function unwrapData<T>(response: unknown, fallback: T): T {
  if (!response || typeof response !== 'object') return fallback;
  const outer = response as ApiEnvelope<T>;
  return outer.data?.data ?? fallback;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}
