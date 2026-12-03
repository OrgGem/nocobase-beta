/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const PLUGIN_NAME = 'plugin-migration-manager';
export const ACL_SNIPPET = 'pm.plugin-migration-manager';

export const COLLECTIONS = {
  profiles: 'migrationProfiles',
  runs: 'migrationRuns',
} as const;

export const CHANNELS = {
  local: 'local',
  externalStorage: 'externalStorage',
  git: 'git',
} as const;

export type MigrationChannel = (typeof CHANNELS)[keyof typeof CHANNELS];

export const GIT_LAYOUTS = {
  directory: 'directory',
  singleFile: 'single-file',
} as const;

export type GitBundleLayout = (typeof GIT_LAYOUTS)[keyof typeof GIT_LAYOUTS];

export const RUN_DIRECTIONS = {
  export: 'export',
  import: 'import',
} as const;

export type MigrationDirection = (typeof RUN_DIRECTIONS)[keyof typeof RUN_DIRECTIONS];

export const RUN_STATUS = {
  queued: 'queued',
  running: 'running',
  waitingApproval: 'waiting_approval',
  completed: 'completed',
  rejected: 'rejected',
  failed: 'failed',
} as const;

export type MigrationRunStatus = (typeof RUN_STATUS)[keyof typeof RUN_STATUS];

export const INSTRUCTION_GROUP_KEY = 'migration-manager';

export const INSTRUCTION_TYPES = {
  export: 'migration-export',
  validate: 'migration-validate',
  import: 'migration-import',
} as const;

export const WORKFLOW_KEYS = {
  exportRun: 'migration-export-run',
  importDirect: 'migration-import-direct',
  importApproval: 'migration-import-approval',
} as const;

export const CLUSTER_SYNC_CHANNEL = 'plugin-migration-manager:cluster-sync';

export const ASSOCIATION_FIELD_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany']);

export const BUNDLE_VERSION = 2;
export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
