/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type ID = string | number;

export type CiRunnerBackend = 'external_ci' | 'portainer_ephemeral' | 'cluster_ephemeral' | 'test_manager_default';

export type CiDeployGateMode = 'none' | 'gate_deploy' | 'manual_on_diff_mismatch';

export type CiEventType = 'push' | 'merge_request' | 'pre_deploy_gate' | 'hot_reload_smoke' | 'manual';

export type CiGateRunState =
  | 'queued'
  | 'running_ci'
  | 'triaging'
  | 'publishing_feedback'
  | 'waiting_approval'
  | 'promoting_deploy'
  | 'succeeded'
  | 'failed'
  | 'canceled';

export type CiApprovalState = 'applying' | 'not_required' | 'pending' | 'approved' | 'rejected' | 'invalidated';

export type CiDeployOutcome =
  | 'not_applicable'
  | 'pending'
  | 'deployed'
  | 'blocked'
  | 'failed'
  | 'rolled_back'
  | 'ops_intervention_required';

export type GitCommitStatusState = 'pending' | 'success' | 'failure' | 'error';

export interface CiTriageSummary {
  classification: 'code_regression' | 'baseline_change' | 'flaky_or_infra' | 'unknown';
  confidence: number;
  rootCause: string;
  suggestedAction: string;
  suspectedFiles?: string[];
  agentDispatched?: boolean;
  agentLoopRunId?: number | null;
  triageError?: string | null;
  analyzedAt: string;
}

export interface CiApprovalRecord {
  approvedByUserId?: number | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  approvedCommitSha?: string | null;
  approvedBuildRunId?: number | null;
  approvedBaselineVersions?: Record<string, number> | null;
  originalDiffHash?: string | null;
  invalidatedAt?: string | null;
  invalidatedReason?: string | null;
  invalidatedByCommitSha?: string | null;
}

export interface CiVerifiedAppImage {
  containerId?: string;
  containerName?: string;
  serviceName?: string;
  imageRef: string;
  imageId: string;
  repoDigest?: string | null;
  healthy?: boolean;
}

export interface CiLastKnownGoodSnapshot {
  capturedAt: string;
  stackId: number;
  stackName: string;
  endpointId: number;
  instanceId?: number | null;
  stackFileContent: string;
  env: Array<{ name: string; value: string }>;
  desiredReplicas: number;
  verifiedImageTag?: string | null;
  dockerDaemonId?: string | null;
  verifiedAppImages: CiVerifiedAppImage[];
}

export interface CiRollbackRecord {
  triggeredAt: string;
  reason: string;
  eligible: boolean;
  dbBackwardCompatible: boolean;
  restoredFromCapturedAt?: string | null;
  rollbackSucceeded: boolean;
  rollbackVerifiedAt?: string | null;
  detail: string;
}

export interface CiPipelineRecord {
  id: number;
  key: string;
  name: string;
  enabled: boolean;
  tenantId: number;
  gitRepositoryId?: number | null;
  branchPattern?: string | null;
  protectedBranches?: string[] | null;
  triggerOnPush: boolean;
  triggerOnMergeRequest: boolean;
  pollMergeRequests: boolean;
  webhookSecret?: string | null;
  runnerBackend: CiRunnerBackend;
  portainerInstanceId?: number | null;
  portainerEndpointId?: number | null;
  runnerImage?: string | null;
  runnerCommand?: string | null;
  runnerNetwork?: string | null;
  runnerEnv?: Record<string, string> | null;
  runnerTimeoutMs?: number | null;
  qaInstanceId?: number | null;
  qaEndpointId?: number | null;
  qaStackId?: number | null;
  qaAppServices?: string[] | null;
  publishCommitStatus: boolean;
  statusContext: string;
  publishPrComment: boolean;
  enrichGitReview: boolean;
  portainerPipelineId?: number | null;
  deployStackId?: number | null;
  deployEndpointId?: number | null;
  deployInstanceId?: number | null;
  deployGateMode: CiDeployGateMode;
  gateApproverIds?: number[] | null;
  dbBackwardCompatible?: boolean;
  promotionHalted?: boolean;
  promotionHaltReason?: string | null;
  lastKnownGoodSnapshot?: CiLastKnownGoodSnapshot | null;
  enableAiTriage: boolean;
  agentLoopPatternKey?: string | null;
  smokeOnClusterHotReload: boolean;
  lastPolledMrHeads?: Record<string, string> | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CiGateRunRecord {
  id: number;
  pipelineId: number;
  tenantId: number;
  testRunId?: number | null;
  buildRunId?: number | null;
  deliveryKey?: string | null;
  releaseConfigHash?: string | null;
  promotionStartedAt?: string | null;
  operationId?: string | null;
  gitRepositoryId?: number | null;
  eventType: CiEventType;
  branch: string;
  targetBranch?: string | null;
  commitSha: string;
  baseSha?: string | null;
  commitMessage?: string | null;
  mrIid?: number | null;
  workflowKey?: string | null;
  workflowId?: number | null;
  executionId?: number | null;
  pendingJobId?: number | null;
  manualTaskId?: number | null;
  canApprove?: boolean;
  canRerun?: boolean;
  reviewCurrent?: boolean;
  reviewTarget?: { instanceId?: number | null; endpointId?: number | null; stackId?: number | null };
  state: CiGateRunState;
  testVerdict?: string | null;
  verdictReasonCode?: string | null;
  approvalState?: CiApprovalState | null;
  approvalRecord?: CiApprovalRecord | null;
  deployOutcome?: CiDeployOutcome | null;
  rollbackRecord?: CiRollbackRecord | null;
  commitStatusState?: GitCommitStatusState | null;
  gitFeedbackSyncState?: 'synced' | 'retrying' | 'failed' | 'not_applicable' | null;
  prCommentId?: string | null;
  ephemeralContainerId?: string | null;
  deployTargetSummary?: Record<string, unknown> | null;
  triageResult?: CiTriageSummary | null;
  logs?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  durationMs?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CiGateRunPage {
  items: CiGateRunRecord[];
  total: number;
  pendingCount: number;
}

export interface ParsedGitWebhookEvent {
  provider: 'github' | 'gitlab';
  eventType: 'push' | 'merge_request' | 'ignored';
  repoUrl?: string;
  projectPath?: string;
  branch: string;
  targetBranch?: string | null;
  commitSha: string;
  baseSha?: string | null;
  commitMessage?: string | null;
  mrIid?: number | null;
  sender?: string | null;
  reason?: string;
}
