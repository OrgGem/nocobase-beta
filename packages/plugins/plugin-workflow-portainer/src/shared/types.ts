/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type ID = string | number;

export interface PortainerEnvPair {
  name: string;
  value: string;
}

export interface ConfigurableEnvItem {
  name?: string;
  value?: unknown;
  secret?: boolean;
}

export type RedeployTargetMode = 'stack' | 'webhook';
export type EnvMergeStrategy = 'merge' | 'replace';
export type StackControlAction = 'inspect' | 'start' | 'stop';

export interface PortainerStackRedeployConfig {
  instanceId?: ID | string | null;
  mode?: RedeployTargetMode;
  endpointId?: ID | string | null;
  stackId?: ID | string | null;
  webhookId?: string | null;
  webhookTag?: string | null;
  gitReference?: string | null;
  repullImage?: boolean;
  prune?: boolean;
  envStrategy?: EnvMergeStrategy;
  dynamicEnv?: unknown;
  envText?: string | null;
  envPairs?: ConfigurableEnvItem[];
  timeoutMs?: number;
  ignoreFail?: boolean;
}

export interface PortainerStackControlConfig {
  instanceId?: ID | string | null;
  endpointId?: ID | string | null;
  stackId?: ID | string | null;
  action?: StackControlAction;
  timeoutMs?: number;
  ignoreFail?: boolean;
}

export interface PortainerEndpointSummary {
  id: number;
  name: string;
  type: number;
  status: number;
  url?: string;
}

export interface PortainerStackSummary {
  id: number;
  name: string;
  endpointId: number;
  type: number;
  status: number;
  isGitStack: boolean;
  gitRepoUrl?: string;
  gitReference?: string;
  envCount: number;
}

export interface PortainerDeploymentRecord {
  status: number;
  time?: number;
  message?: string;
}

export interface PortainerStackDetail extends PortainerStackSummary {
  env: PortainerEnvPair[];
  hasSavedGitCredential: boolean;
  gitCredentialId: number;
  gitUsername?: string;
  entryPoint?: string;
  projectPath?: string;
  createdAt?: number;
  createdBy?: string;
  updatedAt?: number;
  updatedBy?: string;
  gitConfigFilePath?: string;
  gitCommitHash?: string;
  deployments?: PortainerDeploymentRecord[];
}

export interface PortainerContainerStats {
  cpuPercent: number;
  memUsageBytes: number;
  memLimitBytes: number;
  memPercent: number;
  netRxBytes: number;
  netTxBytes: number;
  blockReadBytes: number;
  blockWriteBytes: number;
  pids: number;
}

export interface PortainerContainerMount {
  type: string;
  name?: string;
  source?: string;
  destination: string;
  rw: boolean;
}

export interface PortainerContainerNetworkAttachment {
  name: string;
  ipAddress?: string;
}

export interface PortainerContainerSummary {
  id: string;
  fullId?: string;
  name: string;
  service?: string;
  stackName?: string;
  stackId?: number | null;
  endpointId?: number;
  endpointName?: string;
  image: string;
  imageId?: string;
  state: string;
  status: string;
  healthy: boolean;
  created?: number;
  ports?: string[];
  ipAddresses?: string[];
  networks?: PortainerContainerNetworkAttachment[];
  mounts?: PortainerContainerMount[];
  stats?: PortainerContainerStats | null;
}

export type ContainerControlOperation = 'start' | 'stop' | 'restart' | 'remove';

export interface PortainerContainersListSummary {
  totalCount: number;
  filteredCount: number;
  runningCount: number;
  stoppedCount: number;
  unhealthyCount: number;
}

export interface PortainerContainersFilterOptions {
  stacks: string[];
  services: string[];
  states: string[];
  networks: string[];
  images: string[];
  volumes: string[];
}

export interface PortainerContainersListResponse {
  instanceId: number;
  instanceName: string;
  endpointId: number | null;
  endpoints: PortainerEndpointSummary[];
  containers: PortainerContainerSummary[];
  summary: PortainerContainersListSummary;
  filterOptions: PortainerContainersFilterOptions;
  page: number;
  pageSize: number;
  offset?: number;
  limit?: number;
  total?: number;
  sampledAt: string;
}

export interface PortainerContainerStatsBatchResponse {
  instanceId: number;
  statsByKey: Record<string, PortainerContainerStats | null>;
  sampledAt: string;
}

export interface PortainerStackOverviewSummary {
  totalCount: number;
  runningCount: number;
  healthy: boolean;
  totalCpuPercent: number;
  totalMemUsageBytes: number;
  memLimitBytes: number;
  totalMemPercent: number;
  totalNetRxBytes: number;
  totalNetTxBytes: number;
}

export interface PortainerMaskedEnvItem {
  name: string;
  value: string;
  hasExistingValue: boolean;
  sensitive: boolean;
}

export interface PortainerStackOverview {
  detail: Omit<PortainerStackDetail, 'env'> & { env: PortainerMaskedEnvItem[] };
  stackFileContent: string;
  containers: PortainerContainerSummary[];
  summary: PortainerStackOverviewSummary;
  sampledAt: string;
}

export interface PortainerInstanceSummary {
  id: number;
  name: string;
  baseUrl: string;
  apiKey?: string;
  gitUsername?: string;
  gitAccessToken?: string;
  gitCredentialId?: number | null;
  allowInsecureTls?: boolean;
  defaultTimeoutMs?: number;
  isDefault?: boolean;
  enabled?: boolean;
  lastHealthStatus?: string | null;
  lastVersion?: string | null;
  lastCheckedAt?: string | null;
}

export type BuildWaitMode = 'settlement' | 'container_exit_zero';
export type GitPipelineRunState = 'queued' | 'running' | 'succeeded' | 'failed';
export type GitPipelineStage = 'queued' | 'build' | 'deploy' | 'cleanup' | 'done';
export type GitPipelineTriggerSource = 'schedule' | 'manual';

export type ImageUsageFilter = 'all' | 'unused' | 'in_use' | 'dangling';

export interface PortainerImageContainerRef {
  id: string;
  name: string;
  state: string;
  stackName?: string;
  serviceName?: string;
}

export interface PortainerImageMatchedRun {
  runId: number;
  pipelineId: number;
  pipelineName?: string;
  commitSha: string;
  branch: string;
  state: GitPipelineRunState;
  matchedTag?: string;
  createdAt?: string;
}

export interface PortainerImageSummary {
  id: string;
  shortId: string;
  endpointId?: number;
  endpointName?: string;
  repoTags: string[];
  repositories: string[];
  repoDigests: string[];
  sizeBytes: number;
  sharedSizeBytes: number;
  created?: number;
  dangling: boolean;
  inUse: boolean;
  usedByContainers: PortainerImageContainerRef[];
  labels?: Record<string, string>;
  matchedRun?: PortainerImageMatchedRun | null;
}

export interface PortainerImagesListSummary {
  totalCount: number;
  filteredCount?: number;
  inUseCount: number;
  unusedCount: number;
  danglingCount: number;
  totalSizeBytes: number;
  unusedSizeBytes: number;
}

export interface PortainerImagesFilterOptions {
  repositories: string[];
  tags: string[];
  services: string[];
}

export interface PortainerImagesListResponse {
  instanceId: number;
  instanceName: string;
  endpointId: number | null;
  endpoints?: PortainerEndpointSummary[];
  pipelineId?: number | null;
  matchedRepositories?: string[];
  images: PortainerImageSummary[];
  summary: PortainerImagesListSummary;
  filterOptions?: PortainerImagesFilterOptions;
  page?: number;
  pageSize?: number;
  offset?: number;
  limit?: number;
  total?: number;
  sampledAt: string;
}

export interface PortainerImageCleanupRule {
  repositoryFilter?: string | null;
  keepLatestCount?: number;
  maxAgeDays?: number;
  protectedTags?: string | null;
  removeDangling?: boolean;
  pruneBuildCache?: boolean;
}

export type ImageCleanupDecision =
  | 'delete_image'
  | 'untag_only'
  | 'keep_in_use'
  | 'keep_protected'
  | 'keep_recent'
  | 'keep_age';

export interface PortainerImageCleanupCandidate {
  id: string;
  shortId: string;
  targetRef: string;
  repoTags: string[];
  sizeBytes: number;
  created?: number;
  dangling: boolean;
  decision: ImageCleanupDecision;
  reason: string;
}

export interface PortainerImageCleanupResult {
  dryRun: boolean;
  endpointId: number;
  instanceId: number;
  deletedImagesCount: number;
  untaggedCount: number;
  danglingPrunedCount: number;
  reclaimedBytes: number;
  buildCacheReclaimedBytes: number;
  totalReclaimedBytes: number;
  deletedRefs: string[];
  errors: string[];
  candidates: PortainerImageCleanupCandidate[];
  executedAt: string;
}

export interface GitRepositorySummary {
  id: number;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  provider?: string;
}

export interface GitBranchSummary {
  name: string;
  sha?: string;
  isDefault?: boolean;
}

export interface PortainerContainerInspectSummary {
  id: string;
  name: string;
  state: string;
  running: boolean;
  exitCode: number | null;
  oomKilled: boolean;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface PortainerGitPipelineRecord {
  id: number;
  name: string;
  enabled: boolean;
  gitRepositoryId: number;
  gitRepositoryName?: string | null;
  gitRepositoryUrl?: string | null;
  branch: string;
  pollIntervalSec: number;
  lastKnownSha?: string | null;
  lastCheckedAt?: string | null;
  lastCheckError?: string | null;
  injectGitEnv: boolean;
  imageTagEnvName?: string | null;
  imageTagTemplate?: string | null;
  buildInstanceId?: number | null;
  buildEndpointId?: number | null;
  buildStackId: number;
  buildStackName?: string | null;
  buildGitReference?: string | null;
  buildRepullImage: boolean;
  buildPrune: boolean;
  buildWaitMode: BuildWaitMode;
  buildEnvText?: string | null;
  buildTimeoutMs: number;
  deployEnabled: boolean;
  deployInstanceId?: number | null;
  deployEndpointId?: number | null;
  deployStackId?: number | null;
  deployStackName?: string | null;
  deployGitReference?: string | null;
  deployRepullImage: boolean;
  deployPrune: boolean;
  deployEnvText?: string | null;
  deployTimeoutMs: number;
  deployWaitCooldown: boolean;
  deployCooldownBufferSec: number;
  imageRepoFilter?: string | null;
  imageCleanupEnabled: boolean;
  imageKeepCount: number;
  imageMaxAgeDays: number;
  imageProtectedTags?: string | null;
  imagePruneDangling: boolean;
  imagePruneBuildCache: boolean;
  lastRunId?: number | null;
  lastRunState?: GitPipelineRunState | null;
  lastRunAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PortainerGitPipelineInput {
  name: string;
  enabled?: boolean;
  gitRepositoryId: ID;
  branch: string;
  pollIntervalSec?: number;
  injectGitEnv?: boolean;
  imageTagEnvName?: string | null;
  imageTagTemplate?: string | null;
  buildInstanceId?: ID | null;
  buildEndpointId?: ID | null;
  buildStackId: ID;
  buildStackName?: string | null;
  buildGitReference?: string | null;
  buildRepullImage?: boolean;
  buildPrune?: boolean;
  buildWaitMode?: BuildWaitMode;
  buildEnvText?: string | null;
  buildTimeoutMs?: number;
  deployEnabled?: boolean;
  deployInstanceId?: ID | null;
  deployEndpointId?: ID | null;
  deployStackId?: ID | null;
  deployStackName?: string | null;
  deployGitReference?: string | null;
  deployRepullImage?: boolean;
  deployPrune?: boolean;
  deployEnvText?: string | null;
  deployTimeoutMs?: number;
  deployWaitCooldown?: boolean;
  deployCooldownBufferSec?: number;
  imageRepoFilter?: string | null;
  imageCleanupEnabled?: boolean;
  imageKeepCount?: number;
  imageMaxAgeDays?: number;
  imageProtectedTags?: string | null;
  imagePruneDangling?: boolean;
  imagePruneBuildCache?: boolean;
}

export interface PortainerDockerDaemonInfo {
  id: string;
  name?: string;
  architecture?: string;
  osType?: string;
}

export interface PortainerBuiltServiceArtifact {
  serviceName?: string;
  imageRef: string;
  repository: string;
  tag: string;
  imageConfigId?: string | null;
  repoDigest?: string | null;
  architecture?: string | null;
  os?: string | null;
}

export interface PortainerGitPipelineStageSummary {
  stackId: number;
  stackName: string;
  endpointId: number;
  instanceId: number;
  instanceName: string;
  stackType: 'git' | 'compose';
  waitMode?: BuildWaitMode;
  healthy: boolean;
  runningCount: number;
  totalCount: number;
  durationMs: number;
  containers?: PortainerContainerSummary[];
  exitStates?: PortainerContainerInspectSummary[];
  logTail?: string;
  buildRunId?: number;
  gitRepositoryId?: number;
  commitSha?: string;
  dbBackwardCompatible?: boolean;
  resolvedImageTag?: string | null;
  imageTagEnvName?: string | null;
  dockerDaemonId?: string | null;
  dockerArchitecture?: string | null;
  dockerOs?: string | null;
  serviceArtifacts?: PortainerBuiltServiceArtifact[];
}

export interface PortainerGitPipelineRunRecord {
  id: number;
  pipelineId: number;
  gitRepositoryId: number;
  branch: string;
  commitSha: string;
  previousSha?: string | null;
  commitMessage?: string | null;
  triggeredBy: GitPipelineTriggerSource;
  workflowId?: number | null;
  executionId?: number | null;
  state: GitPipelineRunState;
  currentStage: GitPipelineStage;
  deployEnabled: boolean;
  appliedEnv?: Record<string, string> | null;
  buildResult?: PortainerGitPipelineStageSummary | null;
  deployResult?: PortainerGitPipelineStageSummary | { skipped: true } | null;
  cleanupResult?: Omit<PortainerImageCleanupResult, 'candidates'> | null;
  logs?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  durationMs?: number | null;
  createdAt?: string;
}

export interface PortainerStageLiveLogs {
  stage: 'build' | 'deploy';
  stackId: number;
  stackName: string;
  endpointId: number;
  instanceId: number;
  stackStatus?: number;
  deploymentMessages?: PortainerDeploymentRecord[];
  containers: PortainerContainerSummary[];
  selectedContainerId?: string | null;
  containerLogs?: string;
}

export interface PortainerPipelineRunLogsResponse {
  run: PortainerGitPipelineRunRecord;
  pipelineName: string;
  pipelineLogs: string;
  buildLive?: PortainerStageLiveLogs | null;
  deployLive?: PortainerStageLiveLogs | null;
  fetchedAt: string;
}
