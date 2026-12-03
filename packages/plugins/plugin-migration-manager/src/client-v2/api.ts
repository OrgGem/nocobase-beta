/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useFlowContext } from '@nocobase/flow-engine';
import { useMemo } from 'react';
import type {
  AvailableItemsPayload,
  EntityId,
  ImportExecutionResult,
  MigrationBundle,
  MigrationRunRecord,
  TransportArtifactMeta,
  TransportConfig,
  ValidationResult,
} from '../shared/types';

export interface ExternalStorageTargetOption {
  provider: 'directory' | 'fileStorage';
  id: EntityId;
  name: string;
  title: string;
  storageType: string;
  rootPath: string;
}

export interface ExternalStorageFileOption {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
}

export interface GitRepoOption {
  id: EntityId;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  status: string;
  hasLocalClone: boolean;
}

export interface GitRefsPayload {
  branches: string[];
  tags: string[];
  defaultBranch: string;
}

export interface LocalArchiveOption {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface MigrationProfileRecord {
  id: EntityId;
  name: string;
  description?: string | null;
  defaultChannel: string;
  selection?: Record<string, unknown>;
  transportConfig?: TransportConfig;
  importOptions?: Record<string, unknown>;
  requireApproval?: boolean;
  approverIds?: EntityId[];
  updatedAt?: string;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function unwrapApiData<T>(response: unknown): T {
  let current: unknown = response;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isPlainObject(current) || !('data' in current)) {
      break;
    }
    current = current.data;
  }
  return current as T;
}

export function extractApiError(error: unknown, fallback: string): string {
  if (isPlainObject(error)) {
    const resp = error.response;
    if (isPlainObject(resp) && isPlainObject(resp.data)) {
      const data = resp.data;
      if (typeof data.message === 'string' && data.message) {
        return data.message;
      }
      if (Array.isArray(data.errors) && isPlainObject(data.errors[0]) && typeof data.errors[0].message === 'string') {
        return data.errors[0].message;
      }
    }
    if (typeof error.message === 'string' && error.message) {
      return error.message;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

export function useMigrationApi() {
  const ctx = useFlowContext();
  const api = ctx.api;

  return useMemo(
    () => ({
      async listAvailable(): Promise<AvailableItemsPayload> {
        const res = await api.request({ url: 'migration:list', method: 'get' });
        return unwrapApiData<AvailableItemsPayload>(res);
      },

      async exportDirect(selection: Record<string, unknown>): Promise<MigrationBundle> {
        const res = await api.request({
          url: 'migration:export',
          method: 'post',
          data: { data: { selection } },
        });
        return unwrapApiData<MigrationBundle>(res);
      },

      async exportToTransport(
        selection: Record<string, unknown>,
        transport: TransportConfig,
      ): Promise<{ bundle: MigrationBundle; artifactMeta: TransportArtifactMeta }> {
        const res = await api.request({
          url: 'migration:export',
          method: 'post',
          data: { data: { selection, transport, saveToTransport: true } },
          timeout: 180_000,
        });
        return unwrapApiData<{ bundle: MigrationBundle; artifactMeta: TransportArtifactMeta }>(res);
      },

      async validate(payload: {
        bundle?: MigrationBundle;
        transport?: TransportConfig;
      }): Promise<{ validation: ValidationResult; bundle: MigrationBundle }> {
        const res = await api.request({
          url: 'migration:validate',
          method: 'post',
          data: { data: payload },
          timeout: 120_000,
        });
        return unwrapApiData<{ validation: ValidationResult; bundle: MigrationBundle }>(res);
      },

      async runImport(payload: {
        bundle?: MigrationBundle;
        transport?: TransportConfig;
        options?: { preview?: boolean; overwrite?: boolean; preserveWorkflowEnabled?: boolean };
      }): Promise<ImportExecutionResult> {
        const res = await api.request({
          url: 'migration:import',
          method: 'post',
          data: { data: payload },
          timeout: 300_000,
        });
        return unwrapApiData<ImportExecutionResult>(res);
      },

      async enqueueRun(payload: Record<string, unknown>): Promise<MigrationRunRecord> {
        const res = await api.request({
          url: 'migration:enqueueRun',
          method: 'post',
          data: { data: payload },
        });
        return unwrapApiData<MigrationRunRecord>(res);
      },

      async listLocalArchives(): Promise<LocalArchiveOption[]> {
        const res = await api.request({ url: 'migration:localArchives', method: 'get' });
        return unwrapApiData<LocalArchiveOption[]>(res) ?? [];
      },

      async listStorageTargets(): Promise<ExternalStorageTargetOption[]> {
        const res = await api.request({ url: 'migration:storageTargets', method: 'get' });
        return unwrapApiData<ExternalStorageTargetOption[]>(res) ?? [];
      },

      async listStorageFiles(directoryId: EntityId, subPath = ''): Promise<ExternalStorageFileOption[]> {
        const res = await api.request({
          url: 'migration:storageFiles',
          method: 'get',
          params: { directoryId, subPath },
        });
        return unwrapApiData<ExternalStorageFileOption[]>(res) ?? [];
      },

      async listGitRepositories(): Promise<GitRepoOption[]> {
        const res = await api.request({ url: 'migration:gitRepositories', method: 'get' });
        return unwrapApiData<GitRepoOption[]>(res) ?? [];
      },

      async listGitRefs(repositoryId: EntityId): Promise<GitRefsPayload> {
        const res = await api.request({
          url: 'migration:gitRefs',
          method: 'get',
          params: { repositoryId },
        });
        return unwrapApiData<GitRefsPayload>(res);
      },

      async listProfiles(): Promise<MigrationProfileRecord[]> {
        const res = await api.request({
          url: 'migrationProfiles:list',
          method: 'get',
          params: { pageSize: 100, sort: ['-id'] },
        });
        const data = unwrapApiData<MigrationProfileRecord[] | { rows?: MigrationProfileRecord[] }>(res);
        if (Array.isArray(data)) return data;
        return data?.rows ?? [];
      },

      async createProfile(values: Record<string, unknown>): Promise<MigrationProfileRecord> {
        const res = await api.request({
          url: 'migrationProfiles:create',
          method: 'post',
          data: values,
        });
        return unwrapApiData<MigrationProfileRecord>(res);
      },

      async deleteProfile(id: EntityId): Promise<void> {
        await api.request({
          url: 'migrationProfiles:destroy',
          method: 'post',
          params: { filterByTk: id },
        });
      },

      async listRuns(): Promise<MigrationRunRecord[]> {
        const res = await api.request({
          url: 'migrationRuns:list',
          method: 'get',
          params: { pageSize: 50, sort: ['-id'] },
        });
        const data = unwrapApiData<MigrationRunRecord[] | { rows?: MigrationRunRecord[] }>(res);
        if (Array.isArray(data)) return data;
        return data?.rows ?? [];
      },
    }),
    [api],
  );
}
