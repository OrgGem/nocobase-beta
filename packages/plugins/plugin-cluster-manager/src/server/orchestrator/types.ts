/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * Orchestrator Adapter Interface
 *
 * Abstraction layer for container runtimes (Docker, K8s, Swarm).
 * Each adapter implements this interface so the plugin logic is runtime-agnostic.
 */

export interface ContainerInfo {
  id: string;
  name: string;
  status: 'running' | 'stopped' | 'pending' | 'error' | 'creating' | 'exited';
  image: string;
  createdAt: Date;
  cpu?: number;
  memory?: number;
  labels?: Record<string, string>;
}

export interface ScaleResult {
  previousReplicas: number;
  currentReplicas: number;
  containersCreated?: string[];
  containersRemoved?: string[];
}

export interface ContainerStats {
  cpu: number; // percentage 0-100
  memory: number; // bytes
  memoryLimit: number;
  networkRx: number; // bytes
  networkTx: number; // bytes
}

export interface OneShotRunnerSpec {
  name: string;
  image: string;
  command?: string;
  envVars: Record<string, string>;
  networks?: string[];
  namespace?: string;
  timeoutSeconds?: number;
  deadlineMs?: number;
  labels?: Record<string, string>;
  resourceLimits?: {
    memory?: string;
    cpu?: string;
  };
}

export interface OneShotRunnerLaunchResult {
  runnerId: string;
  runnerName: string;
}

export interface OneShotRunnerStatus {
  settled: boolean;
  exitCode?: number | null;
  errorMessage?: string;
}

export interface StackConfig {
  id?: number;
  name: string;
  adapter: 'docker' | 'kubernetes';
  image: string;
  command?: string;
  envVars?: Record<string, string>;
  workerMode?: string;
  /** Stable digest of the resolved worker template, used to detect runtime drift. */
  templateHash?: string;
  volumes?: string[];
  networks?: string[];
  resourceLimits?: {
    memory?: string; // "1536Mi" | "2Gi"
    cpu?: string; // "1" | "500m"
  };
  replicas: number;
  desiredReplicas: number;
  enabled: boolean;
  // K8s specific
  namespace?: string;
  deploymentName?: string;
  serviceAccountName?: string;
  imagePullPolicy?: string;
  k8sContainerName?: string;
  k8sEnv?: Record<string, unknown>[];
  k8sEnvFrom?: Record<string, unknown>[];
  k8sVolumeMounts?: Record<string, unknown>[];
  k8sVolumes?: Record<string, unknown>[];
  // Docker specific
  networkMode?: string;
  restartPolicy?: string;
  /** Raw dockerode HostConfig.SecurityOpt; undefined keeps the default ['no-new-privileges:true']. */
  dockerSecurityOpt?: string[];
  dockerCapAdd?: string[];
  dockerCapDrop?: string[];
  // Raw K8s securityContext passthrough (same convention as k8sEnv/k8sVolumes)
  k8sSecurityContext?: Record<string, unknown>;
  k8sPodSecurityContext?: Record<string, unknown>;
}

export interface IOrchestratorAdapter {
  /** Human-readable adapter name */
  readonly name: string;

  /** Test connectivity to the runtime */
  ping(): Promise<boolean>;

  /** List containers managed by a stack */
  listContainers(stack: StackConfig): Promise<ContainerInfo[]>;

  /** Verify that a runtime container/pod belongs to the requested stack */
  assertManagedByStack(stack: StackConfig, containerId: string): Promise<void>;

  /** Scale stack to N replicas */
  scale(stack: StackConfig, replicas: number): Promise<ScaleResult>;

  /** Start a stopped container */
  startContainer(containerId: string): Promise<void>;

  /** Gracefully stop a running container */
  stopContainer(containerId: string, timeoutSecs?: number): Promise<void>;

  /** Remove/delete a container (force) */
  removeContainer(containerId: string): Promise<void>;

  /** Get real-time resource stats for a container */
  getStats(containerId: string): Promise<ContainerStats>;

  /** Get tail logs from a container */
  getLogs(containerId: string, tail?: number): Promise<string>;

  /** List available networks (if supported by adapter) */
  listNetworks?(): Promise<{ id: string; name: string }[]>;

  /** Launch an isolated one-shot CI runner without inheriting worker/app secrets or binds */
  launchOneShotRunner?(spec: OneShotRunnerSpec): Promise<OneShotRunnerLaunchResult>;

  /** Inspect whether an isolated one-shot CI runner has settled and read its exit code */
  inspectOneShotRunner?(runnerId: string): Promise<OneShotRunnerStatus>;

  /** Read tail logs from an isolated one-shot CI runner before removal */
  readOneShotLogs?(runnerId: string, tail?: number): Promise<string>;

  /** Remove an isolated one-shot CI runner and return true once confirmed gone */
  removeOneShotRunner?(runnerId: string): Promise<boolean>;

  /** Reap any lingering one-shot runners whose deadlineMs has expired */
  reapExpiredOneShotRunners?(nowMs?: number): Promise<string[]>;
}
