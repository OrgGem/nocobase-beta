// SPDX-License-Identifier: Apache-2.0

import type { Database, Model } from '@nocobase/database';
import type { Context } from '@nocobase/actions';
import type { Transaction } from 'sequelize';
import { uid } from '@nocobase/utils';
import type { RoleActionParams } from '@nocobase/acl';
import { GIT_CONFIGURATION_ACTIONS } from '../configuration-access';

function getRecordValue(record: unknown, key: string) {
  if (!record || typeof record !== 'object') return undefined;
  const model = record as { get?: (attribute: string) => unknown } & Record<string, unknown>;
  return typeof model.get === 'function' ? model.get(key) : model[key];
}

export const REPOSITORY_READ_ACTIONS = ['list', 'get'] as const;
export const GIT_READ_ACTIONS = [
  'status',
  'log',
  'branches',
  'diff',
  'fileTree',
  'fileContent',
  'commitDetail',
  'mergeRequests',
  'mergeRequestDetail',
  'mergeRequestNotes',
  'pollerStatus',
  'subtreePreview',
  'subtreeOptions',
] as const;
export const GIT_WRITE_ACTIONS = [
  'clone',
  'pull',
  'push',
  'fetch',
  'checkout',
  'triggerReview',
  'reviewApprovePost',
  'reviewReject',
  'reviewWorkflowRetryPost',
  'pollNow',
  'subtreeRun',
  'subtreeCancelRun',
] as const;

export type RepositoryPermissionScope = {
  ids: Array<number | string>;
  unrestricted: boolean;
  supported: boolean;
};

type ScopeResolution = {
  ids: Set<number | string>;
  unrestricted: boolean;
  supported: boolean;
};

function supportedIds(ids: Iterable<number | string>): ScopeResolution {
  return { ids: new Set(ids), unrestricted: false, supported: true };
}

function unsupportedScope(): ScopeResolution {
  return { ids: new Set(), unrestricted: false, supported: false };
}

function combineScopeBranches(operator: '$and' | '$or', branches: unknown[]): ScopeResolution {
  const resolutions = branches.map(resolveRepositoryScope);
  if (resolutions.some((resolution) => !resolution.supported)) return unsupportedScope();

  if (operator === '$or') {
    if (resolutions.some((resolution) => resolution.unrestricted)) {
      return { ids: new Set(), unrestricted: true, supported: true };
    }
    return supportedIds(resolutions.flatMap((resolution) => [...resolution.ids]));
  }

  const restricted = resolutions.filter((resolution) => !resolution.unrestricted);
  if (restricted.length === 0) {
    return { ids: new Set(), unrestricted: true, supported: true };
  }
  const [first, ...rest] = restricted;
  const ids = new Set([...first.ids].filter((id) => rest.every((resolution) => resolution.ids.has(id))));
  return supportedIds(ids);
}

function resolveRepositoryScope(scope: unknown): ScopeResolution {
  if (scope == null) {
    return { ids: new Set(), unrestricted: true, supported: true };
  }
  if (typeof scope !== 'object' || Array.isArray(scope)) return unsupportedScope();

  const condition = scope as Record<string, unknown>;
  const keys = Object.keys(condition);
  if (keys.length === 0) {
    return { ids: new Set(), unrestricted: true, supported: true };
  }

  const operator = keys.find((key) => key === '$and' || key === '$or');
  if (operator) {
    if (keys.length !== 1 || !Array.isArray(condition[operator])) return unsupportedScope();
    return combineScopeBranches(operator as '$and' | '$or', condition[operator] as unknown[]);
  }

  if (keys.length !== 1 || !('id' in condition)) return unsupportedScope();
  const id = condition.id;
  if (typeof id === 'number' || typeof id === 'string') {
    return supportedIds([id]);
  }
  if (!id || typeof id !== 'object' || Array.isArray(id)) return unsupportedScope();

  const idCondition = id as Record<string, unknown>;
  const idKeys = Object.keys(idCondition);
  if (idKeys.length !== 1) return unsupportedScope();
  const equal = idCondition.$eq;
  if (typeof equal === 'number' || typeof equal === 'string') {
    return supportedIds([equal]);
  }
  const included = idCondition.$in;
  if (Array.isArray(included) && included.every((value) => typeof value === 'number' || typeof value === 'string')) {
    return supportedIds(included as Array<number | string>);
  }
  return unsupportedScope();
}

function actionScope(actionData: Record<string, unknown>): unknown {
  const scopeRow = actionData.scope;
  if (!scopeRow || typeof scopeRow !== 'object') return undefined;
  const scopeRecord = scopeRow as Record<string, unknown>;
  return 'scope' in scopeRecord ? scopeRecord.scope : scopeRecord;
}

export function getRepositoryPermissionScope(actions: Model[], names: readonly string[]): RepositoryPermissionScope {
  const ids = new Set<number | string>();
  let unrestricted = false;
  for (const action of actions) {
    const actionData = action.toJSON() as Record<string, unknown>;
    if (typeof actionData.name !== 'string' || !names.includes(actionData.name)) continue;
    const scope = actionScope(actionData);
    const resolution = resolveRepositoryScope(scope);
    if (!resolution.supported) {
      return { ids: [], unrestricted: false, supported: false };
    }
    if (resolution.unrestricted) {
      unrestricted = true;
      continue;
    }
    resolution.ids.forEach((id) => ids.add(id));
  }
  return { ids: [...ids], unrestricted, supported: true };
}

export function getRepositoryPermissionIds(actions: Model[], names: readonly string[]) {
  return getRepositoryPermissionScope(actions, names).ids;
}

export function repositoryPermissionIdsForDisplay(
  scope: RepositoryPermissionScope,
  repositoryIds: Array<number | string>,
): Array<number | string> {
  return scope.unrestricted ? repositoryIds : scope.ids;
}

export async function syncScopedActions(
  db: Database,
  resource: Model,
  actionNames: readonly string[],
  ids: Array<number | string>,
  options: { unrestricted?: boolean; dataSource?: boolean; transaction?: Transaction; generateId?: () => string } = {},
) {
  const rolesResourceId = getRecordValue(resource, 'id');
  const actionsRepo = db.getRepository(
    options.dataSource ? 'dataSourcesRolesResourcesActions' : 'rolesResourcesActions',
  );
  if (options.dataSource) {
    for (const name of actionNames) {
      const action = await actionsRepo.findOne({
        filter: { rolesResourceId, name },
        appends: ['scope'],
        transaction: options.transaction,
      });
      const scopesRepo = db.getRepository('dataSourcesRolesResourcesScopes');
      const key = `git-manager-${rolesResourceId}-${name}`;
      let scope = action?.get('scope') as Model | undefined;
      const scopeJson = { $and: [{ id: { $in: ids } }] };
      const privateScope =
        scope?.get('key') === key &&
        (await actionsRepo.count({
          filter: { scopeId: scope.get('id') },
          transaction: options.transaction,
        })) === 1;
      if (privateScope) {
        await scopesRepo.update({
          filterByTk: scope.get('id'),
          values: { scope: scopeJson },
          transaction: options.transaction,
          hooks: false,
        });
      } else {
        // Do not mutate shared or independently configured scopes.
        scope = await scopesRepo.create({
          values: {
            id: options.generateId(),
            key,
            dataSourceKey: 'main',
            resourceName: resource.get('name'),
            scope: scopeJson,
          },
          transaction: options.transaction,
          hooks: false,
        });
      }
      const values = { rolesResourceId, name, scopeId: scope.get('id') };
      if (action) {
        await actionsRepo.update({
          filterByTk: action.get('id'),
          values,
          transaction: options.transaction,
          hooks: false,
        });
      } else {
        await actionsRepo.create({
          values: { ...values, fields: null, id: options.generateId() },
          transaction: options.transaction,
          hooks: false,
        });
      }
    }
    return;
  }
  for (const storedActionName of actionNames) {
    const action = await actionsRepo.findOne({
      filter: { rolesResourceId, name: storedActionName },
      appends: ['scope'],
    });
    if (action) {
      if (options.unrestricted) {
        await action.update({ scopeId: null });
        continue;
      }
      const scopeJson = { $and: [{ id: { $in: ids } }] };
      const actionData = action.toJSON() as Record<string, unknown>;
      const actionScopeId =
        getRecordValue(actionData.scope, 'id') || actionData.scopeId || getRecordValue(action, 'scopeId');
      if (typeof actionScopeId === 'number' || typeof actionScopeId === 'string') {
        await db.getRepository('rolesResourcesScopes').update({
          filterByTk: actionScopeId,
          values: { scope: scopeJson },
        });
      } else {
        const newScope = await db.getRepository('rolesResourcesScopes').create({ values: { scope: scopeJson } });
        await action.update({ scopeId: getRecordValue(newScope, 'id') });
      }
    } else {
      if (options.unrestricted) {
        await actionsRepo.create({
          values: { rolesResourceId, name: storedActionName },
        });
        continue;
      }
      const scopeJson = { $and: [{ id: { $in: ids } }] };
      const newScope = await db.getRepository('rolesResourcesScopes').create({ values: { scope: scopeJson } });
      await actionsRepo.create({
        values: { rolesResourceId, name: storedActionName, scopeId: getRecordValue(newScope, 'id') },
      });
    }
  }
}

export async function preserveConfigurationActions(
  db: Database,
  resource: Model,
  permissions: Array<{ name: string; params?: RoleActionParams }>,
  transaction: Transaction,
  generateId: () => string,
) {
  const repository = db.getRepository('dataSourcesRolesResourcesActions');
  for (const { name, params = {} } of permissions) {
    const rolesResourceId = resource.get('id');
    if (await repository.findOne({ filter: { rolesResourceId, name }, transaction })) continue;
    let scopeId: string | null = null;
    if (params.filter || params.own) {
      const scope = await db.getRepository('dataSourcesRolesResourcesScopes').create({
        values: {
          id: generateId(),
          key: params.own ? 'own' : uid(),
          dataSourceKey: 'main',
          resourceName: resource.get('name'),
          scope: params.filter || {},
        },
        transaction,
        hooks: false,
      });
      scopeId = scope.get('id');
    }
    await repository.create({
      values: {
        id: generateId(),
        rolesResourceId,
        name,
        scopeId,
        fields: params.fields || params.whitelist || null,
      },
      transaction,
      hooks: false,
    });
  }
}

export function canManageRepositoryPermissions(ctx: Context): boolean {
  const roles: string[] = ctx.state.currentRoles || [];
  return Boolean(ctx.state.currentUser && ctx.app.acl.can({ roles, resource: 'roles', action: 'update' }));
}

function requirePermissionManager(ctx: Context) {
  if (!canManageRepositoryPermissions(ctx)) ctx.throw(403, ctx.t('Permission denied'));
}

/** Metadata for the permission editor is independent of the editor's own repository scope. */
export async function rolePermissions(ctx: Context, _next: () => Promise<void>) {
  requirePermissionManager(ctx);
  const roleName = ctx.action.params.roleName;
  if (typeof roleName !== 'string' || !roleName) {
    ctx.throw(400, ctx.t('roleName is required', { ns: 'plugin-git-manager' }));
  }
  const resources = await ctx.db.getRepository('dataSourcesRolesResources').find({
    filter: { roleName, dataSourceKey: 'main', name: ['gitRepositories', 'gitManager'] },
    appends: ['actions', 'actions.scope'],
  });
  const repositoryResource = resources.find((resource) => resource.get('name') === 'gitRepositories');
  const gitResource = resources.find((resource) => resource.get('name') === 'gitManager');
  const repositories = await ctx.db.getRepository('gitRepositories').find({ fields: ['id', 'name', 'repoUrl'] });
  const repositoryIds = repositories.map((repository) => repository.get('id') as number | string);
  const readScope = getRepositoryPermissionScope(
    (repositoryResource?.get('actions') || []) as Model[],
    REPOSITORY_READ_ACTIONS,
  );
  const writeScope = getRepositoryPermissionScope((gitResource?.get('actions') || []) as Model[], GIT_WRITE_ACTIONS);
  ctx.body = {
    read: repositoryPermissionIdsForDisplay(readScope, repositoryIds),
    write: repositoryPermissionIdsForDisplay(writeScope, repositoryIds),
    repositories: repositories.map((repository) => ({
      id: repository.get('id'),
      name: repository.get('name'),
      repoUrl: repository.get('repoUrl'),
    })),
  };
}

function permissionIds(ctx: Context, value: unknown): Array<number | string> {
  if (
    !Array.isArray(value) ||
    !value.every(
      (id) =>
        (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
        (typeof id === 'string' && /^\d+$/.test(id) && !/^0+$/.test(id)),
    )
  ) {
    ctx.throw(400, ctx.t('Invalid repository permissions', { ns: 'plugin-git-manager' }));
  }
  return [...new Map(value.map((id: number | string) => [String(id), id])).values()];
}

export async function updateRolePermissions(ctx: Context, _next: () => Promise<void>) {
  requirePermissionManager(ctx);
  const payload = (ctx.action.params.values || ctx.request.body || {}) as {
    roleName?: unknown;
    values?: { read?: unknown; write?: unknown };
  };
  const roleName = payload.roleName || ctx.action.params.roleName;
  if (typeof roleName !== 'string' || !roleName) {
    ctx.throw(400, ctx.t('roleName is required', { ns: 'plugin-git-manager' }));
  }
  const readIds = permissionIds(ctx, payload.values?.read);
  const writeIds = permissionIds(ctx, payload.values?.write);
  const effectiveReadIds = [...new Map([...readIds, ...writeIds].map((id) => [String(id), id])).values()];
  await ctx.app.lockManager.runExclusive(
    `git-manager:role-permissions:${roleName}`,
    async () => {
      const resourceIds = await ctx.db.sequelize.transaction(async (transaction) => {
        const role = await ctx.db.getModel('roles').findOne({
          where: { name: roleName },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!role) ctx.throw(404, ctx.t('Role not found', { ns: 'plugin-git-manager' }));
        const repositories = await ctx.db.getRepository('gitRepositories').find({
          filter: { id: effectiveReadIds },
          fields: ['id'],
          transaction,
        });
        if (repositories.length !== effectiveReadIds.length) {
          ctx.throw(400, ctx.t('Invalid repository permissions', { ns: 'plugin-git-manager' }));
        }
        await ctx.db.getRepository('dataSourcesRoles').firstOrCreate({
          filterKeys: ['roleName', 'dataSourceKey'],
          values: { id: uid(), roleName, dataSourceKey: 'main', strategy: role.get('strategy') },
          transaction,
          hooks: false,
        });
        const ids: Array<number | string> = [];
        for (const name of ['gitRepositories', 'gitManager'] as const) {
          const resource = await ctx.db.getRepository('dataSourcesRolesResources').firstOrCreate({
            filterKeys: ['roleName', 'dataSourceKey', 'name'],
            values: {
              id: ctx.app.snowflakeIdGenerator.generate().toString(),
              roleName,
              dataSourceKey: 'main',
              name,
              usingActionsConfig: true,
            },
            transaction,
            hooks: false,
          });
          const options = {
            dataSource: true,
            transaction,
            generateId: () => ctx.app.snowflakeIdGenerator.generate().toString(),
          };
          // Capture only permissions that were already effective; an absent explicit action remains denied.
          const permissions = GIT_CONFIGURATION_ACTIONS[name].flatMap((action) => {
            const permission = ctx.app.acl.can({ role: roleName, resource: name, action });
            return permission ? [{ name: action, params: permission.params }] : [];
          });
          await preserveConfigurationActions(ctx.db, resource, permissions, transaction, options.generateId);
          await syncScopedActions(
            ctx.db,
            resource,
            name === 'gitRepositories' ? REPOSITORY_READ_ACTIONS : GIT_READ_ACTIONS,
            effectiveReadIds,
            options,
          );
          if (name === 'gitManager') await syncScopedActions(ctx.db, resource, GIT_WRITE_ACTIONS, writeIds, options);
          await ctx.db.getRepository('dataSourcesRolesResources').update({
            filterByTk: resource.get('id'),
            values: { usingActionsConfig: true },
            transaction,
            hooks: false,
          });
          ids.push(resource.get('id'));
        }
        return ids;
      });
      // The official hook reloads the complete resource and broadcasts syncRoleResource after persistence.
      for (const id of resourceIds) {
        await ctx.db.getRepository('dataSourcesRolesResources').update({
          filterByTk: id,
          values: { usingActionsConfig: true },
        });
      }
    },
    60_000,
  );
  ctx.body = { data: 'ok' };
}
