// SPDX-License-Identifier: Apache-2.0

import type { NodeRole } from '../../utils/node';

export type ReloadTier = 'client-only' | 'server-hot-swap' | 'rolling-restart';

export type PendingChangeKind = 'none' | 'client-only' | 'server-and-client' | 'schema-changed';

export type HotReloadMode = 'auto' | 'client-only' | 'server-hot-swap';

export type HotReloadScope = 'local' | 'cluster';

export interface HotReloadMetadata {
  readonly supported: true;
  readonly registeredAiTools?: readonly string[];
  readonly registeredLlmProviders?: readonly string[];
  readonly registeredStorageTypes?: readonly string[];
  readonly registeredWorkflowInstructions?: readonly string[];
}

export interface HotReloadablePlugin {
  readonly hotReloadMeta: HotReloadMetadata;
  beforeHotReload(): Promise<void> | void;
}

export interface PluginFingerprintSet {
  version: string;
  schemaHash: string;
  serverHash: string;
  clientHash: string;
  packageDir: string;
}

export interface PluginRuntimeSnapshot {
  name: string;
  packageName: string;
  loadedAt: string;
  fingerprint: PluginFingerprintSet;
}

export interface PluginReloadInspection {
  name: string;
  packageName: string;
  loadedVersion: string;
  diskVersion: string;
  reloadTier: ReloadTier;
  pendingChanges: PendingChangeKind;
  hotReloadContractSupported: boolean;
  pureClientPlugin: boolean;
  protected: boolean;
  blockedReason?: string;
}

export interface HotReloadPubSubCommand {
  requestId: string;
  name: string;
  packageName: string;
  resolvedTier: 'client-only' | 'server-hot-swap' | 'stage-symlink';
  coordinatorNodeId: string;
}

export interface NodeHotReloadAck {
  nodeId: string;
  hostname: string;
  role: NodeRole;
  status: 'reloaded' | 'skipped' | 'blocked' | 'failed';
  executedTier?: 'client-only' | 'server-hot-swap' | 'stage-symlink';
  previousVersion?: string;
  currentVersion?: string;
  evictedCacheEntries?: number;
  durationMs: number;
  message: string;
  restartRecommended?: boolean;
}

export interface HotReloadExecutionSummary {
  success: boolean;
  requestId: string;
  name: string;
  packageName: string;
  requestedMode: HotReloadMode;
  resolvedTier: ReloadTier;
  pendingChanges: PendingChangeKind;
  restartRequired: boolean;
  fallbackReason?: string;
  nodes: NodeHotReloadAck[];
}

export interface DeployPackageSummary {
  success: boolean;
  name: string;
  packageName: string;
  previousVersion: string | null;
  deployedVersion: string;
  packageDir: string;
  isNewPlugin: boolean;
  reloadResult?: HotReloadExecutionSummary;
  nodes?: NodeHotReloadAck[];
  restartRequired: boolean;
  message: string;
}

export interface BatchTarballInput {
  fileName: string;
  tgzBuffer?: Buffer;
  tgzPath?: string;
}

export type BatchDeployItemStatus = 'deployed' | 'staged_new' | 'restart_required' | 'skipped' | 'failed';

export interface BatchDeployItemResult {
  fileName: string;
  name?: string;
  packageName?: string;
  previousVersion?: string | null;
  deployedVersion?: string;
  status: BatchDeployItemStatus;
  resolvedTier?: ReloadTier;
  restartRequired: boolean;
  durationMs: number;
  message: string;
  error?: string;
  nodes?: NodeHotReloadAck[];
}

export interface BatchDeploySummary {
  success: boolean;
  partialSuccess: boolean;
  total: number;
  deployedCount: number;
  restartRequiredCount: number;
  failedCount: number;
  skippedCount: number;
  restartRequired: boolean;
  executionOrder: string[];
  items: BatchDeployItemResult[];
  message: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isHotReloadablePlugin(value: unknown): value is HotReloadablePlugin {
  if (!isRecord(value)) {
    return false;
  }
  const meta = value.hotReloadMeta;
  if (!isRecord(meta) || meta.supported !== true) {
    return false;
  }
  return typeof value.beforeHotReload === 'function';
}
