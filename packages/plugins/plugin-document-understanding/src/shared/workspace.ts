// SPDX-License-Identifier: Apache-2.0
import type { PipelineDef, JobState, WaitState } from '../server/types';

export interface FlowDraft {
  pipelineId: number;
  version: number;
  definition: PipelineDef;
  activeRevisionId?: number | null;
}

export interface FlowRevision {
  id: number;
  pipelineId: number;
  contentHash: string;
  definition: PipelineDef;
  createdAt?: string;
}

export interface RequestDocument {
  artifactId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface WorkspaceRequest extends JobState {
  requestRef: string;
  requestKind?: 'pipeline' | 'operation';
  flowName?: string;
  flowRevisionId?: number;
  runMode?: 'production' | 'test';
  rawState?: string;
  stateVersion?: number;
  wait?: WaitState;
  documents?: RequestDocument[];
  inputRecorded?: boolean;
  submittedInput?: Record<string, unknown>;
  allowedActions?: string[];
}

export interface RequestPage {
  items: WorkspaceRequest[];
  count: number;
  page: number;
  pageSize: number;
}

export interface WorkspaceRuntimeContext {
  runtimeActions: string[];
  requestDefaults: Record<string, unknown>;
  lockedFields: string[];
  allowedPipelineIds: number[];
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const TERMINAL_REQUEST_STATUSES = ['completed', 'failed', 'cancelled', 'timeout'];
