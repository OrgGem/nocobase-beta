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

export interface PortainerContainerSummary {
  id: string;
  name: string;
  service?: string;
  image: string;
  state: string;
  status: string;
  healthy: boolean;
  created?: number;
  ports?: string[];
  ipAddresses?: string[];
  stats?: PortainerContainerStats | null;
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
export type GitPipelineStage = 'queued' | 'build' | 'deploy' | 'done';
export type GitPipelineTriggerSource = 'schedule' | 'manual';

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
  errorMessage?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  durationMs?: number | null;
  createdAt?: string;
}
