/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { GitBundleLayout, MigrationChannel, MigrationDirection, MigrationRunStatus } from './constants';

export type EntityId = string | number;

export interface FieldBundle {
  name: string;
  type?: string;
  interface?: string;
  description?: string | null;
  primaryKey?: boolean;
  unique?: boolean;
  allowNull?: boolean;
  foreignKey?: string;
  otherKey?: string;
  target?: string;
  targetKey?: string;
  sourceKey?: string;
  through?: string;
  uiSchema?: Record<string, unknown>;
  options?: Record<string, unknown>;
}

export interface CollectionBundle {
  name: string;
  title?: string;
  template?: string;
  primaryKey?: string;
  inherits?: string[];
  view?: boolean;
  options?: Record<string, unknown>;
  fields?: FieldBundle[];
}

export interface WorkflowNodeBundle {
  key: string;
  type: string;
  title?: string | null;
  upstreamKey?: string | null;
  downstreamKey?: string | null;
  branchIndex?: number | null;
  config?: Record<string, unknown>;
}

export interface WorkflowBundle {
  key?: string;
  title: string;
  description?: string | null;
  type: string;
  sync?: boolean;
  enabled?: boolean;
  triggerTitle?: string | null;
  options?: Record<string, unknown>;
  config?: Record<string, unknown>;
  nodes?: WorkflowNodeBundle[];
}

export interface UiSchemaBundle {
  mode?: string;
  rootUid: string;
  sourceType?: string;
  data: Record<string, unknown>;
}

export interface FlowModelBundle {
  rootUid: string;
  sourceType?: string;
  data: Record<string, unknown>;
}

export interface RouteBundle {
  title?: string | null;
  tooltip?: string | null;
  icon?: string | null;
  schemaUid?: string | null;
  menuSchemaUid?: string | null;
  tabSchemaName?: string | null;
  type?: string | null;
  options?: Record<string, unknown> | null;
  sort?: number | null;
  hideInMenu?: boolean | null;
  enableTabs?: boolean | null;
  enableHeader?: boolean | null;
  displayTitle?: boolean | string | null;
  hidden?: boolean | null;
  children?: RouteBundle[];
}

export interface MigrationBundle {
  bundleVersion?: number;
  version?: string;
  exportDate?: string;
  sha256?: string;
  collections?: CollectionBundle[];
  workflows?: WorkflowBundle[];
  uiSchemas?: UiSchemaBundle[];
  flowModels?: FlowModelBundle[];
  desktopRoutes?: RouteBundle[];
  warnings?: MigrationIssue[];
}

export interface ExportSelection {
  collections?: string[];
  workflows?: EntityId[];
  uiSchemas?: Array<string | { uid?: string }>;
  flowModels?: string[];
  desktopRoutes?: Array<EntityId | { id?: EntityId; routeId?: EntityId; schemaUid?: string }>;
}

export interface ImportOptions {
  preview?: boolean;
  overwrite?: boolean;
  preserveWorkflowEnabled?: boolean;
}

export interface MigrationIssue {
  category: 'collection' | 'field' | 'workflow' | 'uiSchema' | 'flowModel' | 'route' | 'transport';
  name: string;
  message: string;
}

export interface FieldConflict {
  collection: string;
  field: string;
  current: Record<string, unknown>;
  incoming: Record<string, unknown>;
}

export interface ValidationResult {
  valid: boolean;
  hasConflicts: boolean;
  counts: {
    collections: number;
    workflows: number;
    uiSchemas: number;
    flowModels: number;
    desktopRoutes: number;
  };
  warnings: MigrationIssue[];
  conflicts: FieldConflict[];
  errors: MigrationIssue[];
}

export interface CategoryExecutionStats {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: MigrationIssue[];
}

export interface ImportExecutionResult {
  success: boolean;
  preview: boolean;
  overwrite: boolean;
  preserveWorkflowEnabled: boolean;
  results: {
    collections: CategoryExecutionStats;
    workflows: CategoryExecutionStats;
    uiSchemas: CategoryExecutionStats;
    flowModels: CategoryExecutionStats;
    desktopRoutes: CategoryExecutionStats;
  };
  summary: {
    totalProcessed: number;
    totalCreated: number;
    totalUpdated: number;
    totalSkipped: number;
    totalFailed: number;
  };
  validation: ValidationResult;
  message: string;
}

export interface AvailableCollectionItem {
  name: string;
  title: string;
  template?: string;
  fields: number;
}

export interface AvailableWorkflowItem {
  id: EntityId;
  key: string;
  title: string;
  type: string;
  enabled: boolean;
}

export interface AvailableRouteItem {
  routeId: EntityId;
  parentId?: EntityId | null;
  displayTitle: string;
  type: string;
  runtime: 'v1' | 'v2' | 'group' | 'link';
  schemaUid: string | null;
  menuSchemaUid: string | null;
  isLink: boolean;
  linkTarget: string | null;
  childrenCount: number;
}

export interface AvailableItemsPayload {
  collections: AvailableCollectionItem[];
  workflows: AvailableWorkflowItem[];
  routes: AvailableRouteItem[];
  uiSchemas: AvailableRouteItem[];
  capabilities: {
    workflow: boolean;
    manualApproval: boolean;
    externalStorage: boolean;
    fileManagerStorage: boolean;
    gitManager: boolean;
  };
}

export interface LocalTransportTarget {
  filename?: string;
  compress?: boolean;
}

export interface ExternalStorageTarget {
  provider: 'directory' | 'fileStorage';
  directoryId?: EntityId;
  storageName?: string;
  remotePath?: string;
  filename?: string;
  compress?: boolean;
}

export interface GitTransportTarget {
  repositoryId: EntityId;
  branch?: string;
  ref?: string;
  targetPath?: string;
  layout?: GitBundleLayout;
  commitMessage?: string;
  push?: boolean;
  fetchBeforeRead?: boolean;
}

export interface TransportConfig {
  channel: MigrationChannel;
  local?: LocalTransportTarget;
  externalStorage?: ExternalStorageTarget;
  git?: GitTransportTarget;
}

export interface TransportArtifactMeta {
  channel: MigrationChannel;
  path: string;
  filename?: string;
  sha256: string;
  sizeBytes: number;
  commitSha?: string;
  branch?: string;
  repositoryId?: EntityId;
  directoryId?: EntityId;
  storageName?: string;
  layout?: GitBundleLayout;
  createdAt: string;
}

export interface MigrationRunRecord {
  id: EntityId;
  title: string;
  direction: MigrationDirection;
  channel: MigrationChannel;
  profileId?: EntityId | null;
  workflowKey?: string | null;
  status: MigrationRunStatus;
  requireApproval?: boolean;
  approverIds?: EntityId[];
  selection?: ExportSelection | null;
  transportConfig?: TransportConfig | null;
  importOptions?: ImportOptions | null;
  artifactMeta?: TransportArtifactMeta | null;
  validationSummary?: ValidationResult | null;
  resultSummary?: ImportExecutionResult['summary'] | Record<string, unknown> | null;
  errorMessage?: string | null;
  executionId?: EntityId | null;
  jobId?: EntityId | null;
  createdById?: EntityId | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface MigrationExportInstructionConfig {
  profileId?: EntityId;
  selection?: ExportSelection;
  channel?: MigrationChannel;
  local?: LocalTransportTarget;
  externalStorage?: ExternalStorageTarget;
  git?: GitTransportTarget;
  ignoreFail?: boolean;
}

export interface MigrationValidateInstructionConfig {
  channel?: MigrationChannel;
  artifactPath?: string;
  local?: LocalTransportTarget;
  externalStorage?: ExternalStorageTarget;
  git?: GitTransportTarget;
  failOnConflicts?: boolean;
  ignoreFail?: boolean;
}

export interface MigrationImportInstructionConfig {
  channel?: MigrationChannel;
  artifactPath?: string;
  local?: LocalTransportTarget;
  externalStorage?: ExternalStorageTarget;
  git?: GitTransportTarget;
  overwrite?: boolean;
  preserveWorkflowEnabled?: boolean;
  ignoreFail?: boolean;
}
