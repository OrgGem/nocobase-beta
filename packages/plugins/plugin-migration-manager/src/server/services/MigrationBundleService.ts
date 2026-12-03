/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import crypto from 'node:crypto';
import type { Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { CollectionsGraph } from '@nocobase/utils';
import { ASSOCIATION_FIELD_TYPES, BUNDLE_VERSION, COLLECTIONS } from '../../shared/constants';
import type {
  AvailableCollectionItem,
  AvailableItemsPayload,
  AvailableRouteItem,
  AvailableWorkflowItem,
  CategoryExecutionStats,
  CollectionBundle,
  EntityId,
  ExportSelection,
  FieldBundle,
  FieldConflict,
  FlowModelBundle,
  ImportExecutionResult,
  ImportOptions,
  MigrationBundle,
  MigrationIssue,
  RouteBundle,
  UiSchemaBundle,
  ValidationResult,
  WorkflowBundle,
  WorkflowNodeBundle,
} from '../../shared/types';
import { canonicalJsonStringify, isValidIdentifier, sanitizeRouteOptions } from '../../shared/validators';
import type { ClusterSyncService } from './ClusterSyncService';

interface ModelRowLike {
  get?: (key?: string) => unknown;
  toJSON?: () => Record<string, unknown>;
  [key: string]: unknown;
}

interface UiSchemaRepositoryLike {
  find: (options?: Record<string, unknown>) => Promise<ModelRowLike[]>;
  findOne: (options?: Record<string, unknown>) => Promise<ModelRowLike | null>;
  create: (options: Record<string, unknown>) => Promise<ModelRowLike>;
  destroy: (options: Record<string, unknown>) => Promise<number>;
  getJsonSchema?: (
    uid: string,
    options?: { includeAsyncNode?: boolean; transaction?: Transaction },
  ) => Promise<Record<string, unknown> | null>;
  insert?: (schema: Record<string, unknown>, options?: { transaction?: Transaction }) => Promise<unknown>;
  remove?: (uid: string, options?: { transaction?: Transaction }) => Promise<unknown>;
}

interface FlowModelRepositoryLike {
  find: (options?: Record<string, unknown>) => Promise<ModelRowLike[]>;
  findOne: (options?: Record<string, unknown>) => Promise<ModelRowLike | null>;
  findModelById?: (
    uid: string,
    options?: { includeAsyncNode?: boolean; readFromCache?: boolean; transaction?: Transaction },
  ) => Promise<Record<string, unknown> | null>;
  insertModel?: (model: Record<string, unknown>, options?: { transaction?: Transaction }) => Promise<unknown>;
  upsertModel?: (model: Record<string, unknown>, options?: { transaction?: Transaction }) => Promise<unknown>;
  remove?: (uid: string, options?: { transaction?: Transaction }) => Promise<unknown>;
  create?: (options: Record<string, unknown>) => Promise<ModelRowLike>;
  destroy?: (options: Record<string, unknown>) => Promise<number>;
}

const INTERNAL_COLLECTIONS = new Set<string>([COLLECTIONS.profiles, COLLECTIONS.runs]);

const STRIPPED_FIELD_OPTION_KEYS = new Set([
  'key',
  'reverseKey',
  'parentKey',
  'collectionName',
  'createdAt',
  'updatedAt',
]);

function toPlain(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') {
    return {};
  }
  const model = row as ModelRowLike;
  if (typeof model.toJSON === 'function') {
    return model.toJSON();
  }
  if (typeof model.get === 'function') {
    const raw = model.get();
    if (raw && typeof raw === 'object') {
      return { ...(raw as Record<string, unknown>) };
    }
  }
  return { ...(row as Record<string, unknown>) };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function emptyStats(): CategoryExecutionStats {
  return { created: 0, updated: 0, skipped: 0, failed: 0, errors: [] };
}

function computeBundleSha256(bundle: MigrationBundle): string {
  const core = {
    collections: bundle.collections ?? [],
    workflows: bundle.workflows ?? [],
    uiSchemas: bundle.uiSchemas ?? [],
    flowModels: bundle.flowModels ?? [],
    desktopRoutes: bundle.desktopRoutes ?? [],
  };
  return crypto.createHash('sha256').update(canonicalJsonStringify(core, 0)).digest('hex');
}

function pickRouteBundleFields(row: Record<string, unknown>): RouteBundle {
  return {
    title: (row.title as string | null | undefined) ?? null,
    tooltip: (row.tooltip as string | null | undefined) ?? null,
    icon: (row.icon as string | null | undefined) ?? null,
    schemaUid: (row.schemaUid as string | null | undefined) ?? null,
    menuSchemaUid: (row.menuSchemaUid as string | null | undefined) ?? null,
    tabSchemaName: (row.tabSchemaName as string | null | undefined) ?? null,
    type: (row.type as string | null | undefined) ?? null,
    options: isPlainRecord(row.options) ? row.options : null,
    sort: typeof row.sort === 'number' ? row.sort : null,
    hideInMenu: typeof row.hideInMenu === 'boolean' ? row.hideInMenu : null,
    enableTabs: typeof row.enableTabs === 'boolean' ? row.enableTabs : null,
    enableHeader: typeof row.enableHeader === 'boolean' ? row.enableHeader : null,
    displayTitle:
      typeof row.displayTitle === 'boolean' || typeof row.displayTitle === 'string' ? row.displayTitle : null,
    hidden: typeof row.hidden === 'boolean' ? row.hidden : null,
  };
}

function sortCollectionsParentFirst(collections: CollectionBundle[]): CollectionBundle[] {
  if (collections.length <= 1) {
    return collections;
  }
  try {
    const graph = CollectionsGraph.build({
      collections: collections.map((col) => ({
        name: col.name,
        inherits: Array.isArray(col.inherits) ? col.inherits : [],
        fields: [],
      })),
      direction: 'reverse',
    });
    const graphlib = CollectionsGraph.graphlib();
    const order: string[] = graphlib.alg.topsort(graph);
    const byName = new Map(collections.map((c) => [c.name, c]));
    const sorted: CollectionBundle[] = [];
    for (const name of order) {
      const found = byName.get(name);
      if (found) {
        sorted.push(found);
        byName.delete(name);
      }
    }
    for (const remaining of byName.values()) {
      sorted.push(remaining);
    }
    return sorted;
  } catch {
    return collections;
  }
}

function cleanFieldOptions(rawOptions: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawOptions)) {
    if (STRIPPED_FIELD_OPTION_KEYS.has(key) || value === undefined) {
      continue;
    }
    if (key === 'reverseField' && isPlainRecord(value)) {
      const revCopy = { ...value };
      delete revCopy.key;
      delete revCopy.reverseKey;
      cleaned[key] = revCopy;
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export class MigrationBundleService {
  constructor(
    private readonly app: Application,
    private readonly clusterSync?: ClusterSyncService,
  ) {}

  private get db() {
    return this.app.db;
  }

  private safeGetRepo(name: string) {
    try {
      return this.db.getRepository(name);
    } catch {
      return null;
    }
  }

  private hasPluginEnabled(candidates: string[]): boolean {
    for (const name of candidates) {
      try {
        const plugin = this.app.pm.get(name) as { enabled?: boolean } | undefined;
        if (plugin && plugin.enabled !== false) {
          return true;
        }
      } catch {
        // Ignore missing plugin lookup
      }
    }
    return false;
  }

  getCapabilities(): AvailableItemsPayload['capabilities'] {
    return {
      workflow:
        Boolean(this.safeGetRepo('workflows')) && this.hasPluginEnabled(['workflow', '@nocobase/plugin-workflow']),
      manualApproval: this.hasPluginEnabled(['workflow-manual', '@nocobase/plugin-workflow-manual']),
      externalStorage:
        Boolean(this.safeGetRepo('externalStorageDirectories')) &&
        this.hasPluginEnabled(['plugin-external-storage-manager', 'external-storage-manager']),
      fileManagerStorage: Boolean(this.safeGetRepo('storages')),
      gitManager:
        Boolean(this.safeGetRepo('gitRepositories')) && this.hasPluginEnabled(['plugin-git-manager', 'git-manager']),
    };
  }

  async listAvailable(): Promise<AvailableItemsPayload> {
    const collectionsRepo = this.safeGetRepo('collections');
    const fieldsRepo = this.safeGetRepo('fields');
    const workflowRepo = this.safeGetRepo('workflows');
    const routeRepo = this.safeGetRepo('desktopRoutes');

    let collections: AvailableCollectionItem[] = [];
    if (collectionsRepo && fieldsRepo) {
      const colRows = await collectionsRepo.find();
      const plainCols = (colRows || []).map(toPlain);
      const nonSystem = plainCols.filter((col) => {
        const name = String(col.name || '');
        if (!name || name.startsWith('_') || INTERNAL_COLLECTIONS.has(name)) {
          return false;
        }
        const opts = isPlainRecord(col.options) ? col.options : {};
        return !opts.origin;
      });
      const names = nonSystem.map((col) => String(col.name));
      const fieldsByCol = new Map<string, number>();
      if (names.length > 0) {
        const fieldRows = await fieldsRepo.find({ filter: { collectionName: { $in: names } } });
        for (const fRow of fieldRows || []) {
          const plain = toPlain(fRow);
          const colName = String(plain.collectionName || '');
          fieldsByCol.set(colName, (fieldsByCol.get(colName) || 0) + 1);
        }
      }
      collections = nonSystem
        .map((col) => {
          const name = String(col.name);
          return {
            name,
            title: String(col.title || name),
            template: typeof col.template === 'string' ? col.template : undefined,
            fields: fieldsByCol.get(name) || 0,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    }

    let workflows: AvailableWorkflowItem[] = [];
    if (workflowRepo) {
      const wfRows = await workflowRepo.find({ filter: { current: true } });
      workflows = (wfRows || [])
        .map(toPlain)
        .map((wf) => ({
          id: wf.id as EntityId,
          key: String(wf.key || ''),
          title: String(wf.title || ''),
          type: String(wf.type || ''),
          enabled: Boolean(wf.enabled),
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
    }

    let routes: AvailableRouteItem[] = [];
    if (routeRepo) {
      const allRouteRows = (await routeRepo.find()) || [];
      const plainRoutes = allRouteRows.map(toPlain);
      const childrenByParent = new Map<EntityId, Record<string, unknown>[]>();
      for (const r of plainRoutes) {
        if (r.parentId != null) {
          const pid = r.parentId as EntityId;
          const list = childrenByParent.get(pid) || [];
          list.push(r);
          childrenByParent.set(pid, list);
        }
      }
      const countDescendants = (routeId: EntityId): number => {
        const kids = childrenByParent.get(routeId) || [];
        let count = kids.length;
        for (const kid of kids) {
          count += countDescendants(kid.id as EntityId);
        }
        return count;
      };

      const roots = plainRoutes.filter((r) => r.parentId == null);
      routes = roots
        .filter((r) => {
          const t = String(r.type || '').toLowerCase();
          return ['group', 'page', 'flowpage', 'menu', 'link'].includes(t);
        })
        .map((r) => {
          const rawType = String(r.type || '');
          const lowerType = rawType.toLowerCase();
          const opts = isPlainRecord(r.options) ? r.options : {};
          const runtime: AvailableRouteItem['runtime'] =
            lowerType === 'flowpage' ? 'v2' : lowerType === 'group' ? 'group' : lowerType === 'link' ? 'link' : 'v1';
          const linkTarget = lowerType === 'link' ? String(opts.to ?? opts.url ?? opts.path ?? '') || null : null;
          return {
            routeId: r.id as EntityId,
            parentId: null,
            displayTitle: String(r.title || (typeof r.displayTitle === 'string' ? r.displayTitle : '') || 'Untitled'),
            type: rawType,
            runtime,
            schemaUid: typeof r.schemaUid === 'string' && r.schemaUid ? r.schemaUid : null,
            menuSchemaUid: typeof r.menuSchemaUid === 'string' && r.menuSchemaUid ? r.menuSchemaUid : null,
            isLink: lowerType === 'link',
            linkTarget,
            childrenCount: countDescendants(r.id as EntityId),
          };
        });
    }

    return {
      collections,
      workflows,
      routes,
      uiSchemas: routes,
      capabilities: this.getCapabilities(),
    };
  }

  async exportBundle(selection: ExportSelection): Promise<MigrationBundle> {
    const warnings: MigrationIssue[] = [];
    const exportedWorkflows: WorkflowBundle[] = [];
    const exportedUiSchemas: UiSchemaBundle[] = [];
    const exportedFlowModels: FlowModelBundle[] = [];
    const exportedRoutes: RouteBundle[] = [];
    const payload: MigrationBundle = {
      bundleVersion: BUNDLE_VERSION,
      version:
        typeof (this.app as { version?: unknown }).version === 'string'
          ? String((this.app as { version?: string }).version)
          : '2.x',
      exportDate: new Date().toISOString(),
      collections: [],
      workflows: exportedWorkflows,
      uiSchemas: exportedUiSchemas,
      flowModels: exportedFlowModels,
      desktopRoutes: exportedRoutes,
      warnings,
    };

    const selectedCollections = Array.isArray(selection.collections) ? selection.collections.filter(Boolean) : [];
    const selectedWorkflows = Array.isArray(selection.workflows)
      ? selection.workflows.filter((v) => v !== undefined && v !== null)
      : [];
    const selectedUiSchemas = Array.isArray(selection.uiSchemas) ? selection.uiSchemas : [];
    const selectedFlowModels = Array.isArray(selection.flowModels) ? selection.flowModels.filter(Boolean) : [];
    const selectedRoutes = Array.isArray(selection.desktopRoutes) ? selection.desktopRoutes : [];

    // 1. Collections & Fields
    if (selectedCollections.length > 0) {
      const collectionsRepo = this.safeGetRepo('collections');
      const fieldsRepo = this.safeGetRepo('fields');
      if (collectionsRepo && fieldsRepo) {
        const colRows = await collectionsRepo.find({ filter: { name: { $in: selectedCollections } } });
        const colMap = new Map<string, Record<string, unknown>>();
        for (const row of colRows || []) {
          const plain = toPlain(row);
          colMap.set(String(plain.name), plain);
        }

        const allFieldRows = await fieldsRepo.find({ filter: { collectionName: { $in: selectedCollections } } });
        const fieldsByCol = new Map<string, Record<string, unknown>[]>();
        for (const fRow of allFieldRows || []) {
          const plain = toPlain(fRow);
          const colName = String(plain.collectionName || '');
          const list = fieldsByCol.get(colName) || [];
          list.push(plain);
          fieldsByCol.set(colName, list);
        }

        const exportedCols: CollectionBundle[] = [];
        for (const name of selectedCollections) {
          const colMeta = colMap.get(name);
          if (!colMeta) {
            warnings.push({ category: 'collection', name, message: `Collection "${name}" was not found.` });
            continue;
          }
          const rawOpts = isPlainRecord(colMeta.options) ? { ...colMeta.options } : {};
          delete rawOpts.origin;
          delete rawOpts.key;

          const runtimeCol = (() => {
            try {
              return this.db.getCollection(name);
            } catch {
              return null;
            }
          })();

          const rawFields = fieldsByCol.get(name) || [];
          const fields: FieldBundle[] = rawFields
            .map((fRow) => {
              let fOpts = isPlainRecord(fRow.options) ? { ...fRow.options } : {};
              if (Object.keys(fOpts).length === 0 && runtimeCol) {
                try {
                  const runtimeField = runtimeCol.getField(String(fRow.name));
                  if (runtimeField?.options && isPlainRecord(runtimeField.options)) {
                    fOpts = { ...runtimeField.options };
                  }
                } catch {
                  // Ignore missing runtime field
                }
              }
              const cleanedOpts = cleanFieldOptions(fOpts);
              const uiSchema = isPlainRecord(fRow.uiSchema)
                ? fRow.uiSchema
                : isPlainRecord(cleanedOpts.uiSchema)
                  ? (cleanedOpts.uiSchema as Record<string, unknown>)
                  : undefined;

              return {
                name: String(fRow.name),
                type:
                  typeof fRow.type === 'string'
                    ? fRow.type
                    : typeof cleanedOpts.type === 'string'
                      ? cleanedOpts.type
                      : undefined,
                interface: typeof fRow.interface === 'string' ? fRow.interface : undefined,
                description: typeof fRow.description === 'string' ? fRow.description : null,
                primaryKey:
                  typeof fRow.primaryKey === 'boolean'
                    ? fRow.primaryKey
                    : typeof cleanedOpts.primaryKey === 'boolean'
                      ? cleanedOpts.primaryKey
                      : undefined,
                unique:
                  typeof fRow.unique === 'boolean'
                    ? fRow.unique
                    : typeof cleanedOpts.unique === 'boolean'
                      ? cleanedOpts.unique
                      : undefined,
                allowNull:
                  typeof fRow.allowNull === 'boolean'
                    ? fRow.allowNull
                    : typeof cleanedOpts.allowNull === 'boolean'
                      ? cleanedOpts.allowNull
                      : undefined,
                foreignKey:
                  typeof fRow.foreignKey === 'string'
                    ? fRow.foreignKey
                    : typeof cleanedOpts.foreignKey === 'string'
                      ? cleanedOpts.foreignKey
                      : undefined,
                otherKey:
                  typeof fRow.otherKey === 'string'
                    ? fRow.otherKey
                    : typeof cleanedOpts.otherKey === 'string'
                      ? cleanedOpts.otherKey
                      : undefined,
                target:
                  typeof fRow.target === 'string'
                    ? fRow.target
                    : typeof cleanedOpts.target === 'string'
                      ? cleanedOpts.target
                      : undefined,
                targetKey:
                  typeof fRow.targetKey === 'string'
                    ? fRow.targetKey
                    : typeof cleanedOpts.targetKey === 'string'
                      ? cleanedOpts.targetKey
                      : undefined,
                sourceKey:
                  typeof fRow.sourceKey === 'string'
                    ? fRow.sourceKey
                    : typeof cleanedOpts.sourceKey === 'string'
                      ? cleanedOpts.sourceKey
                      : undefined,
                through:
                  typeof fRow.through === 'string'
                    ? fRow.through
                    : typeof cleanedOpts.through === 'string'
                      ? cleanedOpts.through
                      : undefined,
                uiSchema,
                options: cleanedOpts,
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

          const inherits = Array.isArray(colMeta.inherits)
            ? (colMeta.inherits as string[])
            : Array.isArray(rawOpts.inherits)
              ? (rawOpts.inherits as string[])
              : undefined;

          exportedCols.push({
            name,
            title: String(colMeta.title || rawOpts.title || name),
            template: String(colMeta.template || rawOpts.template || 'general'),
            primaryKey: String(colMeta.primaryKey || rawOpts.primaryKey || 'id'),
            inherits,
            view: typeof colMeta.view === 'boolean' ? colMeta.view : Boolean(rawOpts.view),
            options: rawOpts,
            fields,
          });
        }
        payload.collections = sortCollectionsParentFirst(exportedCols);
      }
    }

    // 2. Workflows
    if (selectedWorkflows.length > 0) {
      const workflowRepo = this.safeGetRepo('workflows');
      if (workflowRepo) {
        const wfRows = await workflowRepo.find({
          filter: { id: { $in: selectedWorkflows } },
          appends: ['nodes'],
        });
        for (const wfRow of wfRows || []) {
          const wf = toPlain(wfRow);
          const rawNodes = Array.isArray(wf.nodes) ? wf.nodes.map(toPlain) : [];
          rawNodes.sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
          const idToKey = new Map<EntityId, string>();
          for (const n of rawNodes) {
            if (n.id != null && n.key) {
              idToKey.set(n.id as EntityId, String(n.key));
            }
          }
          const nodes: WorkflowNodeBundle[] = rawNodes
            .filter((n) => Boolean(n.key && n.type))
            .map((n) => ({
              key: String(n.key),
              type: String(n.type),
              title: typeof n.title === 'string' ? n.title : null,
              upstreamKey: n.upstreamId != null ? idToKey.get(n.upstreamId as EntityId) ?? null : null,
              downstreamKey: n.downstreamId != null ? idToKey.get(n.downstreamId as EntityId) ?? null : null,
              branchIndex: typeof n.branchIndex === 'number' ? n.branchIndex : null,
              config: isPlainRecord(n.config) ? n.config : {},
            }));

          exportedWorkflows.push({
            key: typeof wf.key === 'string' && wf.key ? wf.key : undefined,
            title: String(wf.title || ''),
            description: typeof wf.description === 'string' ? wf.description : null,
            type: String(wf.type || ''),
            sync: Boolean(wf.sync),
            enabled: Boolean(wf.enabled),
            triggerTitle: typeof wf.triggerTitle === 'string' ? wf.triggerTitle : null,
            options: isPlainRecord(wf.options) ? wf.options : {},
            config: isPlainRecord(wf.config) ? wf.config : {},
            nodes,
          });
        }
      }
    }

    // 3. UI Schemas (v1), FlowModels (v2), and Desktop Routes
    const uiSchemaRepo = this.safeGetRepo('uiSchemas') as UiSchemaRepositoryLike | null;
    const flowModelRepo = this.safeGetRepo('flowModels') as FlowModelRepositoryLike | null;
    const routeRepo = this.safeGetRepo('desktopRoutes');

    const pushedUiUids = new Set<string>();
    const pushedFlowUids = new Set<string>();

    const exportFlowModelByUid = async (uid: string, sourceType: string): Promise<boolean> => {
      if (!uid || pushedFlowUids.has(uid) || !flowModelRepo) {
        return pushedFlowUids.has(uid);
      }
      try {
        let modelTree: Record<string, unknown> | null = null;
        if (typeof flowModelRepo.findModelById === 'function') {
          modelTree = await flowModelRepo.findModelById(uid, { includeAsyncNode: true, readFromCache: false });
        } else {
          const single = await flowModelRepo.findOne({ filter: { uid } });
          if (single) {
            const plain = toPlain(single);
            modelTree = { uid, ...(isPlainRecord(plain.options) ? plain.options : plain) };
          }
        }
        if (modelTree && Object.keys(modelTree).length > 0) {
          exportedFlowModels.push({ rootUid: uid, sourceType, data: modelTree });
          pushedFlowUids.add(uid);
          return true;
        }
      } catch (err) {
        warnings.push({ category: 'flowModel', name: uid, message: String((err as Error).message || err) });
      }
      return false;
    };

    const exportUiSchemaByUid = async (uid: string, sourceType: string): Promise<boolean> => {
      if (!uid || pushedUiUids.has(uid) || !uiSchemaRepo) {
        return pushedUiUids.has(uid);
      }
      try {
        let schemaTree: Record<string, unknown> | null = null;
        if (typeof uiSchemaRepo.getJsonSchema === 'function') {
          schemaTree = await uiSchemaRepo.getJsonSchema(uid, { includeAsyncNode: true });
        } else {
          const single = await uiSchemaRepo.findOne({ filter: { 'x-uid': uid } });
          if (single) {
            const plain = toPlain(single);
            schemaTree = isPlainRecord(plain.schema) ? plain.schema : plain;
          }
        }
        if (schemaTree && Object.keys(schemaTree).length > 0) {
          exportedUiSchemas.push({ mode: 'complete', rootUid: uid, sourceType, data: schemaTree });
          pushedUiUids.add(uid);
          return true;
        }
      } catch (err) {
        warnings.push({ category: 'uiSchema', name: uid, message: String((err as Error).message || err) });
      }
      return false;
    };

    for (const item of selectedUiSchemas) {
      const uid = typeof item === 'string' ? item : isPlainRecord(item) && typeof item.uid === 'string' ? item.uid : '';
      if (uid) {
        const exportedV1 = await exportUiSchemaByUid(uid, 'direct');
        if (!exportedV1) {
          await exportFlowModelByUid(uid, 'direct');
        }
      }
    }

    for (const uid of selectedFlowModels) {
      await exportFlowModelByUid(uid, 'direct');
    }

    if (routeRepo && selectedRoutes.length > 0) {
      const allRoutesRaw = (await routeRepo.find()) || [];
      const allRoutes = allRoutesRaw.map(toPlain);
      const byId = new Map<string, Record<string, unknown>>();
      const childrenMap = new Map<string, Record<string, unknown>[]>();

      for (const r of allRoutes) {
        byId.set(String(r.id), r);
        const parentKey = r.parentId != null ? String(r.parentId) : '__root__';
        const list = childrenMap.get(parentKey) || [];
        list.push(r);
        childrenMap.set(parentKey, list);
      }

      const selectedRoots: Record<string, unknown>[] = [];
      const seenRouteIds = new Set<string>();
      for (const sel of selectedRoutes) {
        let matched: Record<string, unknown> | undefined;
        if (typeof sel === 'number' || (typeof sel === 'string' && /^\d+$/.test(sel))) {
          matched = byId.get(String(sel));
        } else if (isPlainRecord(sel) && (sel.id != null || sel.routeId != null)) {
          matched = byId.get(String(sel.id ?? sel.routeId));
        } else if (typeof sel === 'string') {
          matched = byId.get(sel) ?? allRoutes.find((r) => r.schemaUid === sel);
        }
        if (matched && !seenRouteIds.has(String(matched.id))) {
          seenRouteIds.add(String(matched.id));
          selectedRoots.push(matched);
        }
      }

      const buildRouteSubtree = async (
        node: Record<string, unknown>,
        parentLowerType: string | null,
      ): Promise<RouteBundle | null> => {
        const lowerType = String(node.type || '').toLowerCase();
        const schemaUid = typeof node.schemaUid === 'string' && node.schemaUid ? node.schemaUid : null;
        const menuSchemaUid = typeof node.menuSchemaUid === 'string' && node.menuSchemaUid ? node.menuSchemaUid : null;

        if (lowerType === 'tabs') {
          if (parentLowerType === 'page' || parentLowerType === 'flowpage') {
            if (schemaUid) {
              if (parentLowerType === 'flowpage') {
                const ok = await exportFlowModelByUid(schemaUid, 'tabs');
                if (!ok) {
                  await exportUiSchemaByUid(schemaUid, 'tabs');
                }
              } else {
                const ok = await exportUiSchemaByUid(schemaUid, 'tabs');
                if (!ok) {
                  await exportFlowModelByUid(schemaUid, 'tabs');
                }
              }
            }
            return {
              type: 'tabs',
              schemaUid,
              tabSchemaName: typeof node.tabSchemaName === 'string' ? node.tabSchemaName : null,
              hidden: Boolean(node.hidden),
            };
          }
          return null;
        }

        const entry = pickRouteBundleFields(node);
        if (schemaUid) {
          if (lowerType === 'flowpage') {
            const ok = await exportFlowModelByUid(schemaUid, 'flowPage');
            if (!ok) {
              await exportUiSchemaByUid(schemaUid, 'flowPage');
            }
          } else {
            const ok = await exportUiSchemaByUid(schemaUid, String(node.type || 'route'));
            if (!ok) {
              await exportFlowModelByUid(schemaUid, String(node.type || 'route'));
            }
          }
        }
        if (menuSchemaUid) {
          await exportUiSchemaByUid(menuSchemaUid, 'menu');
        }

        const kids = (childrenMap.get(String(node.id)) || [])
          .slice()
          .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
        const tabKids = kids.filter((k) => String(k.type || '').toLowerCase() === 'tabs');
        const otherKids = kids.filter((k) => String(k.type || '').toLowerCase() !== 'tabs');

        const builtChildren: RouteBundle[] = [];
        if ((lowerType === 'page' || lowerType === 'flowpage') && tabKids.length > 0) {
          for (const tk of tabKids) {
            const packed = await buildRouteSubtree(tk, lowerType);
            if (packed) {
              builtChildren.push(packed);
            }
          }
        }
        for (const ok of otherKids) {
          const childBuilt = await buildRouteSubtree(ok, lowerType);
          if (childBuilt) {
            builtChildren.push(childBuilt);
          }
        }
        entry.children = builtChildren;
        return entry;
      };

      for (const root of selectedRoots) {
        const built = await buildRouteSubtree(root, null);
        if (built) {
          exportedRoutes.push(built);
        }
      }
    }

    payload.sha256 = computeBundleSha256(payload);
    return payload;
  }

  async validateBundle(bundle: MigrationBundle): Promise<ValidationResult> {
    const collections = Array.isArray(bundle.collections) ? bundle.collections : [];
    const workflows = Array.isArray(bundle.workflows) ? bundle.workflows : [];
    const uiSchemas = Array.isArray(bundle.uiSchemas) ? bundle.uiSchemas : [];
    const flowModels = Array.isArray(bundle.flowModels) ? bundle.flowModels : [];
    const desktopRoutes = Array.isArray(bundle.desktopRoutes) ? bundle.desktopRoutes : [];

    const warnings: MigrationIssue[] = [];
    const conflicts: FieldConflict[] = [];
    const errors: MigrationIssue[] = [];

    if (typeof bundle.sha256 === 'string' && bundle.sha256.trim().length > 0) {
      const expectedSha256 = computeBundleSha256(bundle);
      if (bundle.sha256.trim().toLowerCase() !== expectedSha256) {
        errors.push({
          category: 'transport',
          name: 'sha256',
          message: 'Bundle SHA-256 checksum mismatch (file may be corrupted or modified).',
        });
      }
    }

    // Validate identifiers & route links upfront
    for (const col of collections) {
      if (!isValidIdentifier(col?.name)) {
        errors.push({
          category: 'collection',
          name: String(col?.name ?? ''),
          message: `Invalid collection identifier "${String(col?.name ?? '')}".`,
        });
        continue;
      }
      for (const f of col.fields || []) {
        if (!isValidIdentifier(f?.name)) {
          errors.push({
            category: 'field',
            name: `${col.name}.${String(f?.name ?? '')}`,
            message: `Invalid field identifier "${String(f?.name ?? '')}" in collection "${col.name}".`,
          });
        }
      }
    }

    const checkRouteTreeSafety = (routes: RouteBundle[]) => {
      for (const route of routes) {
        try {
          if (route.options != null) {
            sanitizeRouteOptions(route.options);
          }
        } catch (err) {
          errors.push({
            category: 'route',
            name: String(route.title || route.schemaUid || 'route'),
            message: String((err as Error).message || err),
          });
        }
        if (Array.isArray(route.children) && route.children.length > 0) {
          checkRouteTreeSafety(route.children);
        }
      }
    };
    checkRouteTreeSafety(desktopRoutes);

    // Batch check existing collections & fields (no N+1)
    const collectionsRepo = this.safeGetRepo('collections');
    const fieldsRepo = this.safeGetRepo('fields');
    const colNames = collections.map((c) => c.name).filter(isValidIdentifier);

    if (collectionsRepo && fieldsRepo && colNames.length > 0) {
      const existingColsRaw = await collectionsRepo.find({ filter: { name: { $in: colNames } } });
      const existingColSet = new Set((existingColsRaw || []).map((r) => String(toPlain(r).name)));

      const existingFieldsRaw = await fieldsRepo.find({ filter: { collectionName: { $in: colNames } } });
      const existingFieldMap = new Map<string, Record<string, unknown>>();
      for (const fRow of existingFieldsRaw || []) {
        const plain = toPlain(fRow);
        existingFieldMap.set(`${String(plain.collectionName)}.${String(plain.name)}`, plain);
      }

      for (const col of collections) {
        if (!existingColSet.has(col.name)) {
          continue;
        }
        let newCount = 0;
        let existingCount = 0;
        for (const incomingField of col.fields || []) {
          const existing = existingFieldMap.get(`${col.name}.${incomingField.name}`);
          if (!existing) {
            newCount += 1;
            continue;
          }
          existingCount += 1;
          const exOpts = isPlainRecord(existing.options) ? existing.options : {};
          const inOpts = isPlainRecord(incomingField.options) ? incomingField.options : {};
          const curSummary = {
            type: existing.type ?? exOpts.type ?? null,
            interface: existing.interface ?? exOpts.interface ?? null,
            unique: Boolean(existing.unique ?? exOpts.unique ?? false),
            allowNull: existing.allowNull ?? exOpts.allowNull ?? true,
            primaryKey: Boolean(existing.primaryKey ?? exOpts.primaryKey ?? false),
            target: existing.target ?? exOpts.target ?? null,
          };
          const incSummary = {
            type: incomingField.type ?? inOpts.type ?? curSummary.type,
            interface: incomingField.interface ?? inOpts.interface ?? curSummary.interface,
            unique: Boolean(incomingField.unique ?? inOpts.unique ?? curSummary.unique),
            allowNull: incomingField.allowNull ?? inOpts.allowNull ?? curSummary.allowNull,
            primaryKey: Boolean(incomingField.primaryKey ?? inOpts.primaryKey ?? curSummary.primaryKey),
            target: incomingField.target ?? inOpts.target ?? curSummary.target,
          };
          const differs =
            curSummary.type !== incSummary.type ||
            curSummary.interface !== incSummary.interface ||
            curSummary.unique !== incSummary.unique ||
            curSummary.allowNull !== incSummary.allowNull ||
            curSummary.primaryKey !== incSummary.primaryKey ||
            curSummary.target !== incSummary.target;
          if (differs) {
            conflicts.push({
              collection: col.name,
              field: incomingField.name,
              current: curSummary,
              incoming: incSummary,
            });
          }
        }
        warnings.push({
          category: 'collection',
          name: col.name,
          message: `Collection exists (${newCount} new field(s), ${existingCount} existing field(s)).`,
        });
      }
    }

    // Batch check workflows (current: true)
    const workflowRepo = this.safeGetRepo('workflows');
    if (workflowRepo && workflows.length > 0) {
      const existingWfs = ((await workflowRepo.find({ filter: { current: true } })) || []).map(toPlain);
      const byKey = new Map<string, Record<string, unknown>>();
      const byTitleType = new Map<string, Record<string, unknown>>();
      for (const wf of existingWfs) {
        if (wf.key) {
          byKey.set(String(wf.key), wf);
        }
        byTitleType.set(`${String(wf.title || '')}::${String(wf.type || '')}`, wf);
      }
      for (const wf of workflows) {
        const match =
          (wf.key ? byKey.get(wf.key) : undefined) ??
          byTitleType.get(`${String(wf.title || '')}::${String(wf.type || '')}`);
        if (match) {
          warnings.push({
            category: 'workflow',
            name: String(wf.title || wf.key),
            message: 'Workflow already exists (will be updated only when overwrite=true).',
          });
        }
      }
    }

    // Batch check uiSchemas
    const uiSchemaRepo = this.safeGetRepo('uiSchemas');
    const uiUids = uiSchemas.map((s) => s?.rootUid).filter((v): v is string => typeof v === 'string' && v.length > 0);
    if (uiSchemaRepo && uiUids.length > 0) {
      const existingSchemas = await uiSchemaRepo.find({ filter: { 'x-uid': { $in: uiUids } } });
      const existingUidSet = new Set((existingSchemas || []).map((r) => String(toPlain(r)['x-uid'])));
      for (const uid of uiUids) {
        if (existingUidSet.has(uid)) {
          warnings.push({
            category: 'uiSchema',
            name: uid,
            message: 'Legacy UI Schema already exists (will be replaced only when overwrite=true).',
          });
        }
      }
    }

    // Batch check flowModels (v2)
    const flowModelRepo = this.safeGetRepo('flowModels');
    const flowUids = flowModels
      .map((m) => m?.rootUid)
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
    if (flowModelRepo && flowUids.length > 0) {
      const existingModels = await flowModelRepo.find({ filter: { uid: { $in: flowUids } } });
      const existingFlowSet = new Set((existingModels || []).map((r) => String(toPlain(r).uid)));
      for (const uid of flowUids) {
        if (existingFlowSet.has(uid)) {
          warnings.push({
            category: 'flowModel',
            name: uid,
            message: 'Modern v2 FlowModel already exists (will be replaced only when overwrite=true).',
          });
        }
      }
    }

    return {
      valid: errors.length === 0,
      hasConflicts: conflicts.length > 0,
      counts: {
        collections: collections.length,
        workflows: workflows.length,
        uiSchemas: uiSchemas.length,
        flowModels: flowModels.length,
        desktopRoutes: desktopRoutes.length,
      },
      warnings,
      conflicts,
      errors,
    };
  }

  async importBundle(bundle: MigrationBundle, options: ImportOptions = {}): Promise<ImportExecutionResult> {
    const preview = Boolean(options.preview);
    const overwrite = Boolean(options.overwrite);
    const preserveWorkflowEnabled = Boolean(options.preserveWorkflowEnabled);

    const validation = await this.validateBundle(bundle);
    const results: ImportExecutionResult['results'] = {
      collections: emptyStats(),
      workflows: emptyStats(),
      uiSchemas: emptyStats(),
      flowModels: emptyStats(),
      desktopRoutes: emptyStats(),
    };

    if (!validation.valid) {
      results.collections.errors.push(
        ...validation.errors.filter((e) => e.category === 'collection' || e.category === 'field'),
      );
      results.desktopRoutes.errors.push(...validation.errors.filter((e) => e.category === 'route'));
      return {
        success: false,
        preview,
        overwrite,
        preserveWorkflowEnabled,
        results,
        summary: {
          totalProcessed: 0,
          totalCreated: 0,
          totalUpdated: 0,
          totalSkipped: 0,
          totalFailed: validation.errors.length,
        },
        validation,
        message: validation.errors.map((e) => e.message).join('; ') || 'Validation failed.',
      };
    }

    const collections = sortCollectionsParentFirst(Array.isArray(bundle.collections) ? bundle.collections : []);
    const workflows = Array.isArray(bundle.workflows) ? bundle.workflows : [];
    const uiSchemas = Array.isArray(bundle.uiSchemas) ? bundle.uiSchemas : [];
    const flowModels = Array.isArray(bundle.flowModels) ? bundle.flowModels : [];
    const desktopRoutes = Array.isArray(bundle.desktopRoutes) ? bundle.desktopRoutes : [];

    let touchedCollections = false;
    let touchedWorkflows = false;
    let touchedUiSchemas = false;
    let touchedFlowModels = false;
    const syncedCollectionNames = new Set<string>();

    // 1. Two-pass Collections & Fields Import
    if (collections.length > 0) {
      const collectionsRepo = this.safeGetRepo('collections');
      const fieldsRepo = this.safeGetRepo('fields');
      if (collectionsRepo && fieldsRepo) {
        const deferredAssociations: Array<{ collectionName: string; field: FieldBundle }> = [];

        const buildFieldPayload = (collectionName: string, field: FieldBundle): Record<string, unknown> => {
          const cleanedOpts = cleanFieldOptions(isPlainRecord(field.options) ? field.options : {});
          const values: Record<string, unknown> = {
            ...cleanedOpts,
            collectionName,
            name: field.name,
            type: field.type || (cleanedOpts.type as string | undefined) || 'string',
            interface: field.interface || (cleanedOpts.interface as string | undefined) || 'input',
          };
          if (field.description !== undefined) values.description = field.description;
          if (field.primaryKey !== undefined) values.primaryKey = field.primaryKey;
          if (field.unique !== undefined) values.unique = field.unique;
          if (field.allowNull !== undefined) values.allowNull = field.allowNull;
          if (field.foreignKey !== undefined) values.foreignKey = field.foreignKey;
          if (field.otherKey !== undefined) values.otherKey = field.otherKey;
          if (field.target !== undefined) values.target = field.target;
          if (field.targetKey !== undefined) values.targetKey = field.targetKey;
          if (field.sourceKey !== undefined) values.sourceKey = field.sourceKey;
          if (field.through !== undefined) values.through = field.through;
          if (field.uiSchema !== undefined) values.uiSchema = field.uiSchema;
          return values;
        };

        const upsertField = async (collectionName: string, field: FieldBundle) => {
          const existingField = await fieldsRepo.findOne({ filter: { collectionName, name: field.name } });
          if (!existingField) {
            if (!preview) {
              await fieldsRepo.create({ values: buildFieldPayload(collectionName, field) });
              syncedCollectionNames.add(collectionName);
              touchedCollections = true;
            }
            return 'created' as const;
          }
          if (overwrite) {
            if (!preview) {
              const existingPlain = toPlain(existingField);
              const filterKey = existingPlain.key ?? existingPlain.id;
              const payload = buildFieldPayload(collectionName, field);
              delete payload.collectionName;
              delete payload.name;
              await fieldsRepo.update({
                filterByTk: filterKey as EntityId,
                values: payload,
              });
              syncedCollectionNames.add(collectionName);
              touchedCollections = true;
            }
            return 'updated' as const;
          }
          return 'skipped' as const;
        };

        // Pass 1: Collections + Scalar fields
        for (const col of collections) {
          try {
            const existingCol = await collectionsRepo.findOne({ filter: { name: col.name } });
            const rawOpts = isPlainRecord(col.options) ? { ...col.options } : {};
            delete rawOpts.origin;
            delete rawOpts.key;

            if (!existingCol) {
              if (!preview) {
                const colValues: Record<string, unknown> = {
                  ...rawOpts,
                  name: col.name,
                  title: col.title || col.name,
                  template: col.template || (rawOpts.template as string | undefined) || 'general',
                  primaryKey: col.primaryKey || (rawOpts.primaryKey as string | undefined) || 'id',
                  autoGenId:
                    typeof rawOpts.autoGenId === 'boolean'
                      ? rawOpts.autoGenId
                      : col.primaryKey && col.primaryKey !== 'id'
                        ? false
                        : true,
                  createdAt: typeof rawOpts.createdAt === 'boolean' ? rawOpts.createdAt : true,
                  updatedAt: typeof rawOpts.updatedAt === 'boolean' ? rawOpts.updatedAt : true,
                  createdBy: typeof rawOpts.createdBy === 'boolean' ? rawOpts.createdBy : true,
                  updatedBy: typeof rawOpts.updatedBy === 'boolean' ? rawOpts.updatedBy : true,
                  sortable: typeof rawOpts.sortable === 'boolean' ? rawOpts.sortable : false,
                  logging: typeof rawOpts.logging === 'boolean' ? rawOpts.logging : true,
                };
                if (Array.isArray(col.inherits) && col.inherits.length > 0) {
                  colValues.inherits = col.inherits;
                }
                if (typeof col.view === 'boolean') {
                  colValues.view = col.view;
                }
                await collectionsRepo.create({ values: colValues });
                syncedCollectionNames.add(col.name);
                touchedCollections = true;
              }
              results.collections.created += 1;
            } else if (overwrite) {
              if (!preview) {
                await collectionsRepo.update({
                  filterByTk: col.name,
                  values: {
                    title: col.title || col.name,
                  },
                });
                syncedCollectionNames.add(col.name);
                touchedCollections = true;
              }
              results.collections.updated += 1;
            } else {
              results.collections.skipped += 1;
            }

            for (const field of col.fields || []) {
              const fieldType = String(
                field.type || (isPlainRecord(field.options) ? field.options.type : '') || 'string',
              );
              if (ASSOCIATION_FIELD_TYPES.has(fieldType)) {
                deferredAssociations.push({ collectionName: col.name, field });
                continue;
              }
              const fieldOutcome = await upsertField(col.name, field);
              if (existingCol && fieldOutcome === 'created' && !overwrite) {
                // Ensure collection with newly added fields counts as updated rather than purely skipped
                results.collections.skipped = Math.max(0, results.collections.skipped - 1);
                results.collections.updated += 1;
              }
            }
          } catch (err) {
            results.collections.failed += 1;
            results.collections.errors.push({
              category: 'collection',
              name: col.name,
              message: String((err as Error).message || err),
            });
          }
        }

        // Pass 2: Association fields after all collections exist
        for (const assoc of deferredAssociations) {
          try {
            await upsertField(assoc.collectionName, assoc.field);
          } catch (err) {
            results.collections.failed += 1;
            results.collections.errors.push({
              category: 'field',
              name: `${assoc.collectionName}.${assoc.field.name}`,
              message: String((err as Error).message || err),
            });
          }
        }

        // Live sync altered/created collections without restarting app
        if (!preview && syncedCollectionNames.size > 0) {
          const orderedNames = Array.from(syncedCollectionNames);
          const collectionsRepoLoader = collectionsRepo as unknown as {
            load?: (opts?: { filter?: Record<string, unknown>; skipExist?: boolean }) => Promise<void>;
          };
          try {
            if (typeof collectionsRepoLoader.load === 'function') {
              await collectionsRepoLoader.load({
                filter: { name: { $in: orderedNames } },
              });
            } else {
              const appWithCm = this.app as unknown as { collectionManager?: { reload?: () => Promise<void> } };
              await appWithCm.collectionManager?.reload?.();
            }
          } catch (err) {
            results.collections.errors.push({
              category: 'collection',
              name: orderedNames.join(','),
              message: `Collection runtime load warning: ${String((err as Error).message || err)}`,
            });
          }
          for (const colName of orderedNames) {
            try {
              const runtimeCol = this.db.getCollection(colName) as
                | {
                    options?: Record<string, unknown>;
                    model?: { tableAttributes?: Record<string, unknown> };
                    sync: (opts?: Record<string, unknown>) => Promise<void>;
                  }
                | undefined;
              if (!runtimeCol || runtimeCol.options?.view || runtimeCol.options?.sql) {
                continue;
              }
              const attrCount = Object.keys(runtimeCol.model?.tableAttributes || {}).length;
              if (attrCount === 0 && !this.db.inDialect('postgres')) {
                continue;
              }
              await runtimeCol.sync({ force: false, alter: { drop: false } });
            } catch (err) {
              results.collections.errors.push({
                category: 'collection',
                name: colName,
                message: `Schema sync warning: ${String((err as Error).message || err)}`,
              });
            }
          }
        }
      }
    }

    // 2. Workflows Import (current: true + preserve key + transactional)
    if (workflows.length > 0) {
      const workflowRepo = this.safeGetRepo('workflows');
      const flowNodeRepo = this.safeGetRepo('flow_nodes') ?? this.safeGetRepo('flowNodes');
      if (workflowRepo && flowNodeRepo) {
        for (const wf of workflows) {
          if (!wf?.title || !wf?.type) {
            results.workflows.skipped += 1;
            continue;
          }
          try {
            let existingWf = wf.key
              ? await workflowRepo.findOne({ filter: { key: wf.key, current: true }, appends: ['nodes'] })
              : null;
            if (!existingWf) {
              existingWf = await workflowRepo.findOne({
                filter: { title: wf.title, type: wf.type, current: true },
                appends: ['nodes'],
              });
            }

            if (existingWf && !overwrite) {
              results.workflows.skipped += 1;
              continue;
            }

            if (preview) {
              if (existingWf) results.workflows.updated += 1;
              else results.workflows.created += 1;
              continue;
            }

            await this.db.sequelize.transaction(async (transaction) => {
              let workflowId: EntityId;
              if (existingWf) {
                const plainWf = toPlain(existingWf);
                workflowId = plainWf.id as EntityId;
                const updateValues: Record<string, unknown> = {
                  title: wf.title,
                  type: wf.type,
                  sync: Boolean(wf.sync),
                  description: wf.description ?? null,
                  triggerTitle: wf.triggerTitle ?? null,
                  options: isPlainRecord(wf.options) ? wf.options : {},
                  config: isPlainRecord(wf.config) ? wf.config : {},
                };
                if (preserveWorkflowEnabled && typeof wf.enabled === 'boolean') {
                  updateValues.enabled = wf.enabled;
                }
                await workflowRepo.update({
                  filterByTk: workflowId,
                  values: updateValues,
                  transaction,
                });
                const oldNodes = Array.isArray(plainWf.nodes) ? plainWf.nodes.map(toPlain) : [];
                for (const oldNode of oldNodes) {
                  await flowNodeRepo.destroy({ filterByTk: oldNode.id as EntityId, transaction });
                }
                results.workflows.updated += 1;
              } else {
                const createValues: Record<string, unknown> = {
                  current: true,
                  enabled: preserveWorkflowEnabled ? Boolean(wf.enabled) : false,
                  title: wf.title,
                  type: wf.type,
                  sync: Boolean(wf.sync),
                  description: wf.description ?? null,
                  triggerTitle: wf.triggerTitle ?? null,
                  options: isPlainRecord(wf.options) ? wf.options : {},
                  config: isPlainRecord(wf.config) ? wf.config : {},
                };
                if (wf.key) {
                  createValues.key = wf.key;
                }
                const createdWf = await workflowRepo.create({ values: createValues, transaction });
                workflowId = toPlain(createdWf).id as EntityId;
                results.workflows.created += 1;
              }

              const nodesInput = Array.isArray(wf.nodes) ? wf.nodes : [];
              const keyToId = new Map<string, EntityId>();

              for (const node of nodesInput) {
                if (!node?.key || !node?.type) continue;
                const createdNode = await flowNodeRepo.create({
                  values: {
                    workflowId,
                    key: node.key,
                    type: node.type,
                    title: node.title ?? null,
                    config: isPlainRecord(node.config) ? node.config : {},
                    upstreamId: null,
                    downstreamId: null,
                    branchIndex: node.branchIndex ?? null,
                  },
                  transaction,
                });
                keyToId.set(node.key, toPlain(createdNode).id as EntityId);
              }

              for (const node of nodesInput) {
                if (!node?.key) continue;
                const nodeId = keyToId.get(node.key);
                if (nodeId == null) continue;
                const upstreamId = node.upstreamKey ? keyToId.get(node.upstreamKey) ?? null : null;
                const downstreamId = node.downstreamKey ? keyToId.get(node.downstreamKey) ?? null : null;
                await flowNodeRepo.update({
                  filterByTk: nodeId,
                  values: {
                    upstreamId,
                    downstreamId,
                    branchIndex: node.branchIndex ?? null,
                  },
                  transaction,
                });
              }
            });
            touchedWorkflows = true;
          } catch (err) {
            results.workflows.failed += 1;
            results.workflows.errors.push({
              category: 'workflow',
              name: String(wf.title || wf.key || 'workflow'),
              message: String((err as Error).message || err),
            });
          }
        }
      }
    }

    // 3. Desktop Routes Import FIRST (NocoBase's desktopRoutes.afterCreate hook creates a stub flowModel for schemaUid)
    const newlyCreatedRouteSchemaUids = new Set<string>();
    if (desktopRoutes.length > 0) {
      const routeRepo = this.safeGetRepo('desktopRoutes');
      if (routeRepo) {
        const importRouteRecursive = async (node: RouteBundle, parentId: EntityId | null): Promise<EntityId | null> => {
          const lowerType = String(node.type || '').toLowerCase();
          if (lowerType === 'tabs') {
            return null;
          }
          try {
            const safeOpts = node.options ? sanitizeRouteOptions(node.options) : null;
            let existingRoute: ModelRowLike | null = null;
            if (node.schemaUid && lowerType !== 'link') {
              existingRoute = await routeRepo.findOne({ filter: { schemaUid: node.schemaUid } });
            } else if (lowerType === 'group' || lowerType === 'link') {
              existingRoute = await routeRepo.findOne({
                filter: {
                  parentId,
                  type: node.type,
                  title: node.title ?? null,
                },
              });
            }

            const tabsChildren = (node.children || []).filter((c) => String(c.type || '').toLowerCase() === 'tabs');
            const nonTabChildren = (node.children || []).filter((c) => String(c.type || '').toLowerCase() !== 'tabs');

            let currentRouteId: EntityId | null = null;

            if (existingRoute) {
              const existingPlain = toPlain(existingRoute);
              currentRouteId = existingPlain.id as EntityId;
              if (overwrite) {
                if (!preview) {
                  await routeRepo.update({
                    filterByTk: currentRouteId,
                    values: {
                      title: node.title ?? existingPlain.title ?? null,
                      tooltip: node.tooltip ?? existingPlain.tooltip ?? null,
                      icon: node.icon ?? existingPlain.icon ?? null,
                      menuSchemaUid: node.menuSchemaUid ?? existingPlain.menuSchemaUid ?? null,
                      tabSchemaName: node.tabSchemaName ?? existingPlain.tabSchemaName ?? null,
                      options: safeOpts ?? existingPlain.options ?? null,
                      sort: node.sort ?? existingPlain.sort ?? null,
                      hideInMenu: node.hideInMenu ?? existingPlain.hideInMenu ?? null,
                      enableTabs: node.enableTabs ?? existingPlain.enableTabs ?? null,
                      enableHeader: node.enableHeader ?? existingPlain.enableHeader ?? null,
                      displayTitle: node.displayTitle ?? existingPlain.displayTitle ?? null,
                      hidden: node.hidden ?? existingPlain.hidden ?? null,
                    },
                  });
                }
                results.desktopRoutes.updated += 1;
              } else {
                results.desktopRoutes.skipped += 1;
              }
            } else {
              if (preview) {
                results.desktopRoutes.created += 1;
                currentRouteId = 0;
              } else {
                const values: Record<string, unknown> = {
                  parentId,
                  title: node.title ?? null,
                  tooltip: node.tooltip ?? null,
                  icon: node.icon ?? null,
                  schemaUid: node.schemaUid ?? null,
                  menuSchemaUid: node.menuSchemaUid ?? null,
                  tabSchemaName: node.tabSchemaName ?? null,
                  type: node.type ?? null,
                  options: safeOpts,
                  sort: node.sort ?? null,
                  hideInMenu: node.hideInMenu ?? null,
                  enableTabs: node.enableTabs ?? null,
                  enableHeader: node.enableHeader ?? null,
                  displayTitle: node.displayTitle ?? null,
                  hidden: node.hidden ?? null,
                };
                if ((lowerType === 'page' || lowerType === 'flowpage') && tabsChildren.length > 0) {
                  values.children = tabsChildren.map((tc) => ({
                    type: 'tabs',
                    schemaUid: tc.schemaUid ?? null,
                    tabSchemaName: tc.tabSchemaName ?? null,
                    hidden: Boolean(tc.hidden),
                  }));
                }
                const created = await routeRepo.create({ values });
                currentRouteId = toPlain(created).id as EntityId;
                if (node.schemaUid) {
                  newlyCreatedRouteSchemaUids.add(node.schemaUid);
                }
                for (const tc of tabsChildren) {
                  if (tc.schemaUid) {
                    newlyCreatedRouteSchemaUids.add(tc.schemaUid);
                  }
                }
                results.desktopRoutes.created += 1;
              }
            }

            for (const child of nonTabChildren) {
              await importRouteRecursive(child, currentRouteId);
            }
            return currentRouteId;
          } catch (err) {
            results.desktopRoutes.failed += 1;
            results.desktopRoutes.errors.push({
              category: 'route',
              name: String(node.title || node.schemaUid || 'route'),
              message: String((err as Error).message || err),
            });
            return null;
          }
        };

        for (const root of desktopRoutes) {
          await importRouteRecursive(root, null);
        }
      }
    }

    // 4. Modern v2 FlowModels Import (Transactional + replaces auto-created route stub + respects overwrite)
    if (flowModels.length > 0) {
      const flowModelRepo = this.safeGetRepo('flowModels') as FlowModelRepositoryLike | null;
      if (flowModelRepo) {
        for (const modelBundle of flowModels) {
          const uid = modelBundle?.rootUid;
          const data = modelBundle?.data;
          if (!uid || !isPlainRecord(data)) {
            results.flowModels.failed += 1;
            continue;
          }
          try {
            const exist = await flowModelRepo.findOne({ filter: { uid } });
            const isAutoRouteStub = Boolean(exist) && newlyCreatedRouteSchemaUids.has(uid);
            if (exist && !isAutoRouteStub && !overwrite) {
              results.flowModels.skipped += 1;
              continue;
            }
            if (preview) {
              if (exist && !isAutoRouteStub) results.flowModels.updated += 1;
              else results.flowModels.created += 1;
              continue;
            }

            await this.db.sequelize.transaction(async (transaction) => {
              if (exist) {
                if (typeof flowModelRepo.remove === 'function') {
                  await flowModelRepo.remove(uid, { transaction });
                } else if (typeof flowModelRepo.destroy === 'function') {
                  await flowModelRepo.destroy({ filter: { uid }, transaction });
                }
              }
              const payloadWithUid = { ...data, uid: data.uid || uid };
              if (typeof flowModelRepo.insertModel === 'function') {
                await flowModelRepo.insertModel(payloadWithUid, { transaction });
              } else if (typeof flowModelRepo.upsertModel === 'function') {
                await flowModelRepo.upsertModel(payloadWithUid, { transaction });
              } else if (typeof flowModelRepo.create === 'function') {
                await flowModelRepo.create({
                  values: { uid, name: String(data.name || ''), options: payloadWithUid },
                  transaction,
                });
              }
            });
            touchedFlowModels = true;
            if (exist && !isAutoRouteStub) results.flowModels.updated += 1;
            else results.flowModels.created += 1;
          } catch (err) {
            results.flowModels.failed += 1;
            results.flowModels.errors.push({
              category: 'flowModel',
              name: uid,
              message: String((err as Error).message || err),
            });
          }
        }
      }
    }

    // 5. Legacy v1 UI Schemas Import (Transactional + respects overwrite)
    if (uiSchemas.length > 0) {
      const uiSchemaRepo = this.safeGetRepo('uiSchemas') as UiSchemaRepositoryLike | null;
      const treeRepo = this.safeGetRepo('uiSchemaTreePath');
      if (uiSchemaRepo) {
        for (const schemaBundle of uiSchemas) {
          const uid = schemaBundle?.rootUid;
          const data = schemaBundle?.data;
          if (!uid || !isPlainRecord(data)) {
            results.uiSchemas.failed += 1;
            continue;
          }
          try {
            const exist = await uiSchemaRepo.findOne({ filter: { 'x-uid': uid } });
            if (exist && !overwrite) {
              results.uiSchemas.skipped += 1;
              continue;
            }
            if (preview) {
              if (exist) results.uiSchemas.updated += 1;
              else results.uiSchemas.created += 1;
              continue;
            }

            await this.db.sequelize.transaction(async (transaction) => {
              if (exist) {
                if (typeof uiSchemaRepo.remove === 'function') {
                  await uiSchemaRepo.remove(uid, { transaction });
                } else {
                  if (treeRepo) {
                    const descendants = await treeRepo.find({ filter: { ancestor: uid }, transaction });
                    const uidsToDelete = (descendants || []).map((d) => String(toPlain(d).descendant)).filter(Boolean);
                    if (uidsToDelete.length > 0) {
                      await treeRepo.destroy({
                        filter: { descendant: { $in: uidsToDelete } },
                        force: true,
                        transaction,
                      });
                      await uiSchemaRepo.destroy({
                        filter: { 'x-uid': { $in: uidsToDelete } },
                        force: true,
                        transaction,
                      });
                    }
                  }
                  await uiSchemaRepo.destroy({ filter: { 'x-uid': uid }, force: true, transaction });
                }
              }
              const schemaPayload = { ...data, 'x-uid': data['x-uid'] || uid };
              if (typeof uiSchemaRepo.insert === 'function') {
                await uiSchemaRepo.insert(schemaPayload, { transaction });
              } else {
                await uiSchemaRepo.create({
                  values: { 'x-uid': uid, name: String(data.name || ''), schema: schemaPayload },
                  transaction,
                });
                if (treeRepo) {
                  await treeRepo.create({
                    values: { ancestor: uid, descendant: uid, depth: 0, async: false, type: null, sort: null },
                    transaction,
                  });
                }
              }
            });
            touchedUiSchemas = true;
            if (exist) results.uiSchemas.updated += 1;
            else results.uiSchemas.created += 1;
          } catch (err) {
            results.uiSchemas.failed += 1;
            results.uiSchemas.errors.push({
              category: 'uiSchema',
              name: uid,
              message: String((err as Error).message || err),
            });
          }
        }
      }
    }

    if (
      !preview &&
      this.clusterSync &&
      (touchedCollections || touchedWorkflows || touchedUiSchemas || touchedFlowModels)
    ) {
      await this.clusterSync.reloadAndBroadcast(
        {
          collections: touchedCollections,
          collectionNames: syncedCollectionNames.size > 0 ? Array.from(syncedCollectionNames) : undefined,
          workflows: touchedWorkflows,
          uiSchemas: touchedUiSchemas,
          flowModels: touchedFlowModels,
        },
        { skipLocalCollections: syncedCollectionNames.size > 0 },
      );
    }

    const cats = [results.collections, results.workflows, results.uiSchemas, results.flowModels, results.desktopRoutes];
    const totalCreated = cats.reduce((acc, c) => acc + c.created, 0);
    const totalUpdated = cats.reduce((acc, c) => acc + c.updated, 0);
    const totalSkipped = cats.reduce((acc, c) => acc + c.skipped, 0);
    const totalFailed = cats.reduce((acc, c) => acc + c.failed, 0);
    const totalProcessed = totalCreated + totalUpdated + totalSkipped + totalFailed;

    return {
      success: totalFailed === 0,
      preview,
      overwrite,
      preserveWorkflowEnabled,
      results,
      summary: {
        totalProcessed,
        totalCreated,
        totalUpdated,
        totalSkipped,
        totalFailed,
      },
      validation,
      message: preview
        ? `Preview completed: ${totalCreated} to create, ${totalUpdated} to update, ${totalSkipped} skipped.`
        : `Import completed: ${totalCreated} created, ${totalUpdated} updated, ${totalSkipped} skipped, ${totalFailed} failed.`,
    };
  }
}
