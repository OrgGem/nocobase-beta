// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { setCurrentRole } from '@nocobase/plugin-acl';
import { isEqual } from 'lodash';
import { createProblem } from '../contracts/du-contracts';
import { DuHttpError } from './ArtifactStorageService';

export const DU_POLICY_COLLECTION = 'doc_understanding_role_policies';
export const DU_RUNTIME_SNIPPET_PREFIX = 'du.document-understanding.runtime.';
export const DU_RUNTIME_ACTIONS = [
  'upload',
  'submit',
  'read',
  'download',
  'cancel',
  'resume',
  'usage',
  'executePipeline',
] as const;
export type DuRuntimeAction = (typeof DU_RUNTIME_ACTIONS)[number];

export interface DuRolePolicy {
  roleName: string;
  enabled: boolean;
  tenantId: string;
  description?: string;
  allowedBusinesses: string[];
  allowedActions: string[];
  allowedPipelineIds: number[];
  requestDefaults: Record<string, unknown>;
  lockedFields: string[];
}

export interface DuMappedRolePolicySummary {
  id: number;
  roleName: string;
  roleTitle: string;
  roleExists: boolean;
  enabled: boolean;
  tenantId: string;
  description: string;
  runtimeActions: DuRuntimeAction[];
  allowedBusinesses: string[];
  allowedActions: string[];
  allowedPipelineIds: number[];
  allowedPipelines: Array<{ id: number; name: string }>;
  lockedFields: string[];
  requestDefaultsCount: number;
  userCount: number;
  apiKeyCount: number;
  updatedAt: string | null;
  createdAt: string | null;
}

export interface DuPrincipal extends DuRolePolicy {
  kind: 'nocobase_api_key' | 'nocobase_user' | 'workflow' | 'ai_tool';
  userId: number;
  credentialFingerprint?: string;
  runtimeActions: DuRuntimeAction[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function plain(value: unknown): Record<string, unknown> {
  if (value && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return (value as { toJSON(): Record<string, unknown> }).toJSON();
  }
  return isRecord(value) ? value : {};
}

export function normalizeRolePolicy(value: unknown): DuRolePolicy {
  const data = plain(value);
  const strings = (field: string): string[] => {
    const values = data[field] ?? [];
    if (!Array.isArray(values) || values.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new Error('Invalid DU role policy');
    }
    return [...new Set(values.map((item: string) => item.trim()))];
  };
  const roleName = typeof data.roleName === 'string' ? data.roleName.trim() : '';
  const tenantId = typeof data.tenantId === 'string' ? data.tenantId.trim() : '';
  const rawDescription = data.description;
  if (rawDescription !== undefined && rawDescription !== null && typeof rawDescription !== 'string') {
    throw new Error('Invalid DU role policy');
  }
  const description = typeof rawDescription === 'string' ? rawDescription.trim() : '';
  const pipelines = data.allowedPipelineIds ?? [];
  const defaults = data.requestDefaults ?? {};
  const lockedFields = strings('lockedFields');
  if (
    !roleName ||
    !tenantId ||
    tenantId === '*' ||
    tenantId.length > 100 ||
    description.length > 500 ||
    typeof data.enabled !== 'boolean' ||
    !isRecord(defaults) ||
    !Array.isArray(pipelines) ||
    pipelines.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
    lockedFields.some((field) => !Object.prototype.hasOwnProperty.call(defaults, field))
  ) {
    throw new Error('Invalid DU role policy');
  }
  return {
    roleName,
    tenantId,
    description,
    enabled: data.enabled,
    allowedBusinesses: strings('allowedBusinesses'),
    allowedActions: strings('allowedActions'),
    allowedPipelineIds: [...new Set(pipelines as number[])],
    requestDefaults: defaults,
    lockedFields,
  };
}

export class DuAccessService {
  constructor(private readonly app: Application) {}

  fail(status: number, message: string): never {
    const code = status === 401 ? 'UNAUTHENTICATED' : status === 404 ? 'NOT_FOUND' : 'PERMISSION_DENIED';
    throw new DuHttpError(
      createProblem(status, code, this.app.i18n.t(message, { ns: 'plugin-document-understanding' })),
    );
  }

  async fromGateway(ctx: Context): Promise<DuPrincipal> {
    const match = /^Bearer\s+(\S+)$/i.exec(ctx.get('Authorization') || '');
    if (ctx.get('x-api-key') || !match || match[1].startsWith('du_live_')) {
      this.fail(401, 'Use a NocoBase API key in the Authorization Bearer header.');
    }
    const authContext: Parameters<ReturnType<Application['authManager']['middleware']>>[0] = Object.create(ctx);
    Object.defineProperties(authContext, {
      action: { value: { resourceName: 'docUnderstandingRuntime', actionName: 'read', params: {} } },
      dataSource: { value: this.app.dataSourceManager.get('main') },
      db: { value: this.app.db },
      skipAuthCheck: { value: false },
    });
    try {
      await this.app.authManager.middleware()(authContext, async () => undefined);
      if (!authContext.state.currentUser) this.fail(401, 'DU authentication is required.');
      await setCurrentRole(authContext, async () => undefined);
    } catch (error) {
      if (error instanceof DuHttpError) throw error;
      this.fail(401, 'The NocoBase credential is invalid, expired, or revoked.');
    }
    return this.fromContext(authContext);
  }

  async fromContext(ctx: Context, kind?: DuPrincipal['kind']): Promise<DuPrincipal> {
    if (ctx.get?.('x-api-key') || /^Bearer\s+du_live_/i.test(ctx.get?.('Authorization') || '')) {
      this.fail(401, 'Use a NocoBase API key in the Authorization Bearer header.');
    }
    const userId = Number(ctx.state?.currentUser?.id || ctx.auth?.user?.id);
    const boundRole = ctx.state?.authTokenRole;
    const roleName = boundRole || ctx.get?.('X-DU-Role') || ctx.state?.currentRole;
    const principal = await this.forIdentity(
      userId,
      roleName,
      kind || (boundRole ? 'nocobase_api_key' : 'nocobase_user'),
    );
    const token = ctx.get?.('Authorization');
    if (token) principal.credentialFingerprint = createHash('sha256').update(token).digest('hex').slice(0, 24);
    this.assertTenant(principal, ctx.get?.('x-tenant-id'));
    return principal;
  }

  async forIdentity(userId: number, roleName: unknown, kind: DuPrincipal['kind']): Promise<DuPrincipal> {
    if (!Number.isSafeInteger(userId) || userId <= 0) this.fail(401, 'DU authentication is required.');
    if (typeof roleName !== 'string' || !roleName || roleName === '__union__') {
      this.fail(403, 'Select one DU role before running Document Understanding.');
    }
    const user = await this.app.db.getRepository('users').findOne({ filterByTk: userId });
    const role =
      user && (await this.app.db.getRepository('users.roles', userId).findOne({ filter: { name: roleName } }));
    if (!role) this.fail(403, 'The DU role is not assigned to this user.');
    const record = await this.app.db
      .getRepository(DU_POLICY_COLLECTION)
      .findOne({ filter: { roleName, enabled: true } });
    if (!record) this.fail(403, 'Document Understanding is not enabled for this role.');
    let policy: DuRolePolicy;
    try {
      policy = normalizeRolePolicy(record);
    } catch {
      this.fail(403, 'Invalid DU role policy.');
    }
    const runtimeActions = DU_RUNTIME_ACTIONS.filter((action) =>
      Boolean(
        this.app.acl.can({
          role: roleName,
          resource: 'docUnderstandingRuntime',
          action,
        }),
      ),
    );
    return { ...policy, kind, userId, runtimeActions };
  }

  require(principal: DuPrincipal, action: DuRuntimeAction): void {
    if (!principal?.enabled || !principal.userId || !principal.runtimeActions?.includes(action)) {
      this.fail(403, 'The DU role does not permit this operation.');
    }
  }

  assertTenant(principal: DuPrincipal, hint: unknown): void {
    if (hint != null && hint !== '' && hint !== principal.tenantId)
      this.fail(403, 'The tenant does not match the DU role.');
  }

  allowsBusiness(principal: DuPrincipal, businessId: string, action: string): boolean {
    return (
      (principal.allowedBusinesses.includes('*') || principal.allowedBusinesses.includes(businessId)) &&
      (principal.allowedActions.includes('*') ||
        principal.allowedActions.includes(action) ||
        principal.allowedActions.includes(`${businessId}:${action}`))
    );
  }

  assertBusiness(principal: DuPrincipal, businessId: string, action: string): void {
    if (!this.allowsBusiness(principal, businessId, action))
      this.fail(403, 'The DU role does not permit this business action.');
  }

  applyDefaults(principal: DuPrincipal, input: Record<string, unknown>): Record<string, unknown> {
    for (const key of principal.lockedFields) {
      if (Object.prototype.hasOwnProperty.call(input, key) && !isEqual(input[key], principal.requestDefaults[key])) {
        this.fail(403, 'A parameter is locked by the DU role policy.');
      }
    }
    return { ...principal.requestDefaults, ...input };
  }

  operationFilter(principal: DuPrincipal): Record<string, unknown> {
    const business = principal.allowedBusinesses.includes('*')
      ? {}
      : { businessId: { $in: principal.allowedBusinesses } };
    const actions = principal.allowedActions.includes('*')
      ? {}
      : {
          $or: principal.allowedActions.map((value) => {
            const colon = value.indexOf(':');
            return colon < 0
              ? { action: value }
              : { businessId: value.slice(0, colon), action: value.slice(colon + 1) };
          }),
        };
    if (!principal.allowedActions.length) return { id: { $in: [] } };
    return { $and: [{ tenantId: principal.tenantId }, business, actions] };
  }

  async assertOperation(principal: DuPrincipal, operationId: string, action: DuRuntimeAction = 'read'): Promise<void> {
    this.require(principal, action);
    const record = await this.app.db.getRepository('doc_understanding_operations').findOne({
      filter: { $and: [this.operationFilter(principal), { operationId }] },
      fields: ['id'],
    });
    if (!record) this.fail(404, 'DU resource not found.');
  }

  async assertArtifact(principal: DuPrincipal, artifactId: string, upload = false): Promise<void> {
    const record = await this.app.db.getRepository('doc_understanding_artifacts').findOne({
      filter: { tenantId: principal.tenantId, artifactId },
    });
    if (!record) this.fail(404, 'DU resource not found.');
    const artifact = plain(record);
    if (artifact.operationId) {
      if (upload) this.fail(403, 'An operation artifact cannot be modified.');
      await this.assertOperation(principal, String(artifact.operationId));
    } else if (Number(artifact.createdById) !== principal.userId) {
      this.fail(404, 'DU resource not found.');
    }
  }

  jobFilter(principal: DuPrincipal): Record<string, unknown> {
    return {
      $and: [
        { tenantId: principal.tenantId },
        {
          $or: [
            { $and: [{ businessId: { $ne: null } }, this.operationFilter(principal)] },
            { businessId: null, pipelineId: { $in: principal.allowedPipelineIds } },
          ],
        },
      ],
    };
  }

  async assertJob(principal: DuPrincipal, id: number, action: DuRuntimeAction): Promise<void> {
    this.require(principal, action);
    const row = await this.app.db.getRepository('doc_understanding_jobs').findOne({
      filter: { $and: [{ id }, this.jobFilter(principal)] },
      fields: ['id'],
    });
    if (!row) this.fail(404, 'DU resource not found.');
  }

  async listRoles(): Promise<
    Array<{ name: string; title: string; hasPolicy: boolean; enabled: boolean; tenantId: string | null }>
  > {
    const [roles, policies] = await Promise.all([
      this.app.db.getRepository('roles').find({ fields: ['name', 'title'] }),
      this.app.db.getRepository(DU_POLICY_COLLECTION).find({ fields: ['roleName', 'enabled', 'tenantId'] }),
    ]);
    const policyByRole = new Map<string, { enabled: boolean; tenantId: string | null }>();
    for (const row of policies) {
      const rName = String(row.get('roleName') || '');
      if (rName) {
        policyByRole.set(rName, {
          enabled: row.get('enabled') === true,
          tenantId: row.get('tenantId') ? String(row.get('tenantId')) : null,
        });
      }
    }
    return roles
      .map((role) => {
        const name = String(role.get('name') || '');
        const title = String(role.get('title') || name);
        const policy = policyByRole.get(name);
        return {
          name,
          title,
          hasPolicy: Boolean(policy),
          enabled: policy?.enabled === true,
          tenantId: policy?.tenantId ?? null,
        };
      })
      .filter((item) => Boolean(item.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listMappedPolicies(): Promise<DuMappedRolePolicySummary[]> {
    const policies = await this.app.db.getRepository(DU_POLICY_COLLECTION).find();
    if (policies.length === 0) return [];

    const roleNames = [...new Set(policies.map((row) => String(row.get('roleName') || '')).filter(Boolean))];
    const [roles, pipelines] = await Promise.all([
      this.app.db.getRepository('roles').find({ filter: { name: { $in: roleNames } }, fields: ['name', 'title'] }),
      this.app.db.getCollection('doc_understanding_pipelines')
        ? this.app.db.getRepository('doc_understanding_pipelines').find({ fields: ['id', 'name'] })
        : Promise.resolve([]),
    ]);

    const roleTitleByName = new Map<string, string>();
    for (const role of roles) {
      const name = String(role.get('name') || '');
      if (name) roleTitleByName.set(name, String(role.get('title') || name));
    }

    const pipelineNameById = new Map<number, string>();
    for (const pipe of pipelines) {
      const id = Number(pipe.get('id'));
      if (Number.isSafeInteger(id) && id > 0) {
        pipelineNameById.set(id, String(pipe.get('name') || `#${id}`));
      }
    }

    const countByRole = async (collectionName: string): Promise<Map<string, number>> => {
      const counts = new Map<string, number>();
      if (!this.app.db.getCollection(collectionName)) return counts;
      try {
        const rows = await this.app.db
          .getRepository(collectionName)
          .find({ filter: { roleName: { $in: roleNames } }, fields: ['roleName'] });
        for (const row of rows) {
          const rName = String(row.get('roleName') || '');
          if (rName) counts.set(rName, (counts.get(rName) || 0) + 1);
        }
      } catch {
        // Ignore optional association collections if unavailable in minimal setups.
      }
      return counts;
    };

    const [userCounts, apiKeyCounts] = await Promise.all([countByRole('rolesUsers'), countByRole('apiKeys')]);

    return policies
      .map((row) => {
        const data = plain(row);
        const roleName = String(data.roleName || '');
        const roleExists = roleTitleByName.has(roleName);
        const allowedPipelineIds = Array.isArray(data.allowedPipelineIds)
          ? data.allowedPipelineIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
          : [];
        const requestDefaults = isRecord(data.requestDefaults) ? data.requestDefaults : {};
        const runtimeActions = DU_RUNTIME_ACTIONS.filter((action) =>
          Boolean(
            this.app.acl.can({
              role: roleName,
              resource: 'docUnderstandingRuntime',
              action,
            }),
          ),
        );
        return {
          id: Number(data.id || 0),
          roleName,
          roleTitle: roleTitleByName.get(roleName) || roleName,
          roleExists,
          enabled: data.enabled === true,
          tenantId: String(data.tenantId || ''),
          description: typeof data.description === 'string' ? data.description : '',
          runtimeActions,
          allowedBusinesses: Array.isArray(data.allowedBusinesses) ? data.allowedBusinesses.map(String) : [],
          allowedActions: Array.isArray(data.allowedActions) ? data.allowedActions.map(String) : [],
          allowedPipelineIds,
          allowedPipelines: allowedPipelineIds.map((id) => ({
            id,
            name: pipelineNameById.get(id) || `#${id}`,
          })),
          lockedFields: Array.isArray(data.lockedFields) ? data.lockedFields.map(String) : [],
          requestDefaultsCount: Object.keys(requestDefaults).length,
          userCount: userCounts.get(roleName) || 0,
          apiKeyCount: apiKeyCounts.get(roleName) || 0,
          updatedAt: data.updatedAt ? String(data.updatedAt) : null,
          createdAt: data.createdAt ? String(data.createdAt) : null,
        };
      })
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.roleName.localeCompare(b.roleName);
      });
  }

  async togglePolicy(roleName: string, enabled: boolean): Promise<{ roleName: string; enabled: boolean }> {
    const cleanName = String(roleName || '').trim();
    if (!cleanName || typeof enabled !== 'boolean') {
      this.fail(403, 'Invalid DU role policy.');
    }
    const repo = this.app.db.getRepository(DU_POLICY_COLLECTION);
    const existing = await repo.findOne({ filter: { roleName: cleanName } });
    if (!existing) {
      this.fail(404, 'DU resource not found.');
    }
    if (enabled && !(await this.app.db.getRepository('roles').findOne({ filter: { name: cleanName } }))) {
      this.fail(404, 'The DU role does not exist.');
    }
    await repo.update({ filterByTk: existing.get('id'), values: { enabled } });
    return { roleName: cleanName, enabled };
  }

  async deletePolicy(roleName: string): Promise<{ roleName: string; deleted: boolean }> {
    const cleanName = String(roleName || '').trim();
    if (!cleanName) {
      this.fail(403, 'Invalid DU role policy.');
    }
    const repo = this.app.db.getRepository(DU_POLICY_COLLECTION);
    const existing = await repo.findOne({ filter: { roleName: cleanName } });
    if (!existing) {
      this.fail(404, 'DU resource not found.');
    }
    await repo.destroy({ filterByTk: existing.get('id') });
    const role = await this.app.db.getRepository('roles').findOne({ filterByTk: cleanName });
    if (role) {
      const snippets = ((role.get('snippets') as string[]) || []).filter(
        (name) => !name.startsWith('pm.document-understanding.runtime.') && !name.startsWith(DU_RUNTIME_SNIPPET_PREFIX),
      );
      await this.app.db.getRepository('roles').update({
        filterByTk: cleanName,
        values: { snippets },
      });
    }
    return { roleName: cleanName, deleted: true };
  }

  async getPolicy(roleName: string): Promise<Record<string, unknown> | null> {
    const row = await this.app.db.getRepository(DU_POLICY_COLLECTION).findOne({ filter: { roleName } });
    return row
      ? {
          ...plain(row),
          runtimeActions: DU_RUNTIME_ACTIONS.filter((action) =>
            Boolean(
              this.app.acl.can({
                role: roleName,
                resource: 'docUnderstandingRuntime',
                action,
              }),
            ),
          ),
        }
      : null;
  }

  async savePolicy(values: unknown): Promise<DuRolePolicy> {
    let policy: DuRolePolicy;
    try {
      policy = normalizeRolePolicy(values);
    } catch {
      this.fail(403, 'Invalid DU role policy.');
    }
    if (!(await this.app.db.getRepository('roles').findOne({ filter: { name: policy.roleName } }))) {
      this.fail(404, 'The DU role does not exist.');
    }
    const repo = this.app.db.getRepository(DU_POLICY_COLLECTION);
    const actions = plain(values).runtimeActions;
    if (
      actions !== undefined &&
      (!Array.isArray(actions) || actions.some((action) => !DU_RUNTIME_ACTIONS.includes(action)))
    ) {
      this.fail(403, 'Invalid DU role policy.');
    }
    await this.app.db.sequelize.transaction(async (transaction) => {
      const existing = await repo.findOne({ filter: { roleName: policy.roleName }, transaction });
      if (existing) await repo.update({ filterByTk: existing.get('id'), values: policy, transaction });
      else await repo.create({ values: policy, transaction });
    });
    if (Array.isArray(actions)) {
      const role = await this.app.db.getRepository('roles').findOne({ filterByTk: policy.roleName });
      if (role) {
        const snippets = ((role.get('snippets') as string[]) || []).filter(
          (name) =>
            !name.startsWith('pm.document-understanding.runtime.') && !name.startsWith(DU_RUNTIME_SNIPPET_PREFIX),
        );
        await this.app.db.getRepository('roles').update({
          filterByTk: policy.roleName,
          values: {
            snippets: [...snippets, ...actions.map((action) => `${DU_RUNTIME_SNIPPET_PREFIX}${action}`)],
          },
        });
      }
    }
    return policy;
  }

  async legacyProfiles(): Promise<Record<string, unknown>[]> {
    const rows = await this.app.db.getRepository('doc_understanding_api_keys').find({
      fields: [
        'id',
        'name',
        'tenantId',
        'allowedBusinesses',
        'allowedActions',
        'requestDefaults',
        'lockedFields',
        'status',
        'legacyStatus',
        'expiresAt',
        'lastUsedAt',
      ],
    });
    return rows.map(plain);
  }

  async importLegacyProfile(id: number, roleName: string, dryRun: boolean): Promise<DuRolePolicy> {
    const rows = await this.legacyProfiles();
    const legacy = rows.find((row) => Number(row.id) === id);
    if (!legacy) this.fail(404, 'DU resource not found.');
    const policy = normalizeRolePolicy({ ...legacy, roleName, enabled: false, allowedPipelineIds: [] });
    const existing = await this.getPolicy(roleName);
    if (existing && !isEqual(normalizeRolePolicy(existing), policy))
      this.fail(403, 'The role already has a different DU policy.');
    if (!dryRun && !existing) await this.savePolicy(policy);
    return policy;
  }
}
