// SPDX-License-Identifier: Apache-2.0
import { createMockServer, type MockServer } from '@nocobase/test';
import PluginDocumentUnderstandingServer from '../plugin';
import { DU_RUNTIME_ACTIONS } from '../services/DuAccessService';
import RetireDuApiKeys from '../migrations/20261129000000-retire-du-api-keys';
import { createDynamicPipelineToolsProvider } from '../tools/document-understanding-tool';
import type { Context } from '@nocobase/actions';
import type { PipelineDef } from '../types';

describe('DU native API key authentication', () => {
  let app: MockServer;
  let plugin: PluginDocumentUnderstandingServer;
  let token: string;
  let keyId: number;
  let userId: number;
  const roleName = 'du_test';

  beforeAll(async () => {
    app = await createMockServer({
      registerActions: true,
      acl: true,
      plugins: [
        'acl',
        'error-handler',
        'field-sort',
        'users',
        'ui-schema-storage',
        'data-source-main',
        'auth',
        'data-source-manager',
        'collection-tree',
        'system-settings',
        'api-keys',
      ],
    });
    plugin = new PluginDocumentUnderstandingServer(app, { name: 'plugin-document-understanding' });
    await plugin.beforeLoad();
    await plugin.load();
    await app.db.sync();
    const user = await app.db.getRepository('users').findOne();
    userId = user.id;
    await app.db.getRepository('roles').create({
      values: {
        name: roleName,
        snippets: DU_RUNTIME_ACTIONS.map((action) => `pm.document-understanding.runtime.${action}`),
      },
    });
    await app.db.getRepository('rolesUsers').create({ values: { userId, roleName } });
    await plugin.service.access.savePolicy({
      roleName,
      enabled: true,
      tenantId: 'tenant-a',
      allowedBusinesses: ['document-core'],
      allowedActions: ['extract'],
      allowedPipelineIds: [],
      requestDefaults: {},
      lockedFields: [],
    });
    const admin = await app.agent().login(user);
    const created = await admin.resource('apiKeys').create({
      values: {
        name: 'DU_NATIVE_TEST',
        role: { name: roleName },
        expiresIn: '1d',
      },
    });
    expect(created.status).toBe(200);
    token = created.body.data.token;
    keyId = (await app.db.getRepository('apiKeys').findOne({ filter: { name: 'DU_NATIVE_TEST' } })).id;
  });

  afterAll(async () => {
    await plugin?.beforeStop();
    await app?.destroy();
  });

  it('uses native authentication and the fixed role on both aliases', async () => {
    for (const path of ['/api/du/v1/operations', '/api/v1/operations']) {
      const response = await app.agent().get(path).set('Authorization', `Bearer ${token}`).set('X-Role', 'root');
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    }
  });

  it('rejects legacy and mixed credentials', async () => {
    for (const authorization of ['Bearer du_live_invalid', `Bearer ${token}`]) {
      const response = await app
        .agent()
        .get('/api/du/v1/operations')
        .set('Authorization', authorization)
        .set('X-API-Key', 'du_live_invalid');
      expect(response.status).toBe(401);
    }
  });

  it('rejects tenant overrides and direct private collection access', async () => {
    expect(
      (
        await app
          .agent()
          .get('/api/du/v1/operations')
          .set('Authorization', `Bearer ${token}`)
          .set('X-Tenant-Id', 'tenant-b')
      ).status,
    ).toBe(403);
    const root = await app.agent().login(await app.db.getRepository('users').findOne({ filterByTk: userId }));
    for (const collection of [
      'operations',
      'artifacts',
      'jobs',
      'checkpoints',
      'role_policies',
      'api_keys',
      'config',
    ]) {
      expect((await root.get(`/doc_understanding_${collection}:list`)).status).toBe(403);
    }
  });

  it('rejects expired and invalid Bearer tokens', async () => {
    const expired = app.authManager.jwt.sign({ userId, roleName }, { expiresIn: -1 });
    for (const value of [expired, `${token}broken`, 'du_live_invalid']) {
      expect((await app.agent().get('/api/v1/operations').set('Authorization', `Bearer ${value}`)).status).toBe(401);
    }
  });

  it('uses the bound role even when X-DU-Role requests root and enforces admin separation', async () => {
    const keyAgent = app.agent();
    expect(
      (
        await keyAgent
          .get('/docUnderstanding:listOperations')
          .set('Authorization', `Bearer ${token}`)
          .set('X-DU-Role', 'root')
      ).status,
    ).toBe(200);
    for (const action of ['getConfig', 'getRolePolicy', 'listLegacyProfiles']) {
      expect((await keyAgent.get(`/docUnderstanding:${action}`).set('Authorization', `Bearer ${token}`)).status).toBe(
        403,
      );
    }
    expect(
      (
        await keyAgent
          .post('/docUnderstanding:saveRolePolicy')
          .set('Authorization', `Bearer ${token}`)
          .send({ roleName, enabled: true })
      ).status,
    ).toBe(403);
  });

  it('requires one explicit session role and never grants root an implicit DU policy', async () => {
    const root = await app.agent().login(await app.db.getRepository('users').findOne({ filterByTk: userId }));
    expect((await root.get('/docUnderstanding:listOperations').set('X-Role', 'root')).status).toBe(403);
    expect((await root.get('/docUnderstanding:listOperations').set('X-Role', '__union__')).status).toBe(403);
    expect((await root.get('/docUnderstanding:listOperations').set('X-DU-Role', roleName)).status).toBe(200);
  });

  it('applies current runtime grants and policy enablement to the next request', async () => {
    const policy = await plugin.service.access.getPolicy(roleName);
    try {
      await plugin.service.access.savePolicy({ ...policy, runtimeActions: ['read'] });
      expect(
        (
          await app
            .agent()
            .post('/api/du/v1/uploads')
            .set('Authorization', `Bearer ${token}`)
            .send({ fileName: 'blocked.txt', sizeBytes: 0 })
        ).status,
      ).toBe(403);
      expect((await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${token}`)).status).toBe(200);
      await plugin.service.access.savePolicy({ ...policy, enabled: false });
      expect((await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${token}`)).status).toBe(403);
    } finally {
      await plugin.service.access.savePolicy(policy);
    }
  });

  it("grants runtime permissions without removing a normal role's plugin-management exclusions", async () => {
    const operator = 'du_operator_no_plugin_management';
    await app.db.getRepository('roles').create({
      values: { name: operator, snippets: ['!pm', '!pm.*', '!ui.*'] },
    });
    await app.db.getRepository('rolesUsers').create({ values: { userId, roleName: operator } });
    const policy = {
      roleName: operator,
      enabled: true,
      tenantId: 'tenant-a',
      allowedBusinesses: ['document-core'],
      allowedActions: ['extract'],
      allowedPipelineIds: [],
      requestDefaults: {},
      lockedFields: [],
      runtimeActions: ['read', 'upload'],
    };
    await plugin.service.access.savePolicy(policy);
    expect((await plugin.service.access.forIdentity(userId, operator, 'nocobase_user')).runtimeActions).toEqual([
      'upload',
      'read',
    ]);
    expect(app.acl.can({ role: operator, resource: 'docUnderstanding', action: 'updateConfig' })).toBeNull();
    expect((await app.db.getRepository('roles').findOne({ filterByTk: operator })).get('snippets')).toEqual(
      expect.arrayContaining(['!pm', '!pm.*', '!ui.*']),
    );
    await plugin.service.access.savePolicy({ ...policy, runtimeActions: ['read'] });
    expect((await plugin.service.access.forIdentity(userId, operator, 'nocobase_user')).runtimeActions).toEqual([
      'read',
    ]);
  });

  it('filters before pagination and usage aggregation', async () => {
    const repo = app.db.getRepository('doc_understanding_operations');
    for (const [operationId, tenantId, action, inputTokens] of [
      ['allowed', 'tenant-a', 'extract', 3],
      ['other-action', 'tenant-a', 'transform', 100],
      ['other-tenant', 'tenant-b', 'extract', 200],
    ] as const) {
      await repo.create({
        values: {
          operationId,
          tenantId,
          businessId: 'document-core',
          action,
          state: 'SUCCEEDED',
          usage: { inputTokens, outputTokens: 1, costMicrousd: 5, provider: 'test', model: 'test' },
        },
      });
    }
    const list = await app.agent().get('/api/du/v1/operations?limit=1').set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual(['allowed']);
    const usage = await app
      .agent()
      .get('/api/du/v1/usage/summary?from=2000-01-01&to=2100-01-01')
      .set('Authorization', `Bearer ${token}`);
    expect(usage.status, JSON.stringify(usage.body)).toBe(200);
    expect(usage.body.totalOperations).toBe(1);
    expect(usage.body.inputTokens).toBe(3);
    const events = await app
      .agent()
      .get('/api/du/v1/usage/events?provider=test&limit=1')
      .set('Authorization', `Bearer ${token}`);
    expect(events.status, JSON.stringify(events.body)).toBe(200);
    expect(events.body.items.map((event: { operationId: string }) => event.operationId)).toEqual(['allowed']);
    expect(
      (await app.agent().get('/api/v1/operations/other-action/result').set('Authorization', `Bearer ${token}`)).status,
    ).toBe(404);
    expect(
      (await app.agent().post('/api/v1/operations/other-tenant/cancel').set('Authorization', `Bearer ${token}`)).status,
    ).toBe(404);
  });

  it('checks artifact ownership, linked operation scope, and locked defaults', async () => {
    const access = plugin.service.access;
    const principal = await access.forIdentity(userId, roleName, 'nocobase_api_key');
    const repo = app.db.getRepository('doc_understanding_artifacts');
    await repo.create({ values: { artifactId: 'other-owner', tenantId: 'tenant-a', createdById: null } });
    await repo.create({
      values: { artifactId: 'other-operation', tenantId: 'tenant-a', operationId: 'other-action', createdById: userId },
    });
    await repo.create({
      values: { artifactId: 'linked', tenantId: 'tenant-a', operationId: 'allowed', createdById: userId },
    });
    for (const artifactId of ['other-owner', 'other-operation']) {
      expect(
        (await app.agent().get(`/api/v1/artifacts/${artifactId}/download`).set('Authorization', `Bearer ${token}`))
          .status,
      ).toBe(404);
    }
    expect(
      (await app.agent().put('/api/v1/uploads/linked/content').set('Authorization', `Bearer ${token}`).send('replace'))
        .status,
    ).toBe(403);
    expect(() =>
      access.applyDefaults(
        { ...principal, requestDefaults: { model: 'fixed' }, lockedFields: ['model'] },
        { model: 'other' },
      ),
    ).toThrow();
  });

  it('does not let business wildcards authorize an unlisted pipeline job', async () => {
    const principal = await plugin.service.access.forIdentity(userId, roleName, 'nocobase_api_key');
    const row = await app.db
      .getRepository('doc_understanding_jobs')
      .create({ values: { tenantId: 'tenant-a', pipelineId: 999 } });
    await expect(
      plugin.service.access.assertJob(
        { ...principal, allowedBusinesses: ['*'], allowedActions: ['*'] },
        row.id,
        'read',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('imports legacy metadata explicitly and never activates the new policy', async () => {
    const legacy = await app.db.getRepository('doc_understanding_api_keys').create({
      values: {
        name: 'legacy',
        keyHash: 'private-hash',
        status: 'active',
        tenantId: 'legacy-tenant',
        allowedBusinesses: ['document-core'],
        allowedActions: ['extract'],
        requestDefaults: { model: 'fixed' },
        lockedFields: ['model'],
      },
    });
    const migration = new RetireDuApiKeys({
      db: app.db,
      queryInterface: app.db.sequelize.getQueryInterface(),
      sequelize: app.db.sequelize,
    });
    await migration.up();
    await migration.up();
    await legacy.reload();
    expect(legacy.get('status')).toBe('revoked');
    expect(legacy.get('legacyStatus')).toBe('active');
    const profiles = await plugin.service.access.legacyProfiles();
    expect(profiles[0]).not.toHaveProperty('keyHash');
    await app.db.getRepository('roles').create({ values: { name: 'legacy-role' } });
    const preview = await plugin.service.access.importLegacyProfile(legacy.id, 'legacy-role', true);
    expect(preview.enabled).toBe(false);
    expect(await plugin.service.access.getPolicy('legacy-role')).toBeNull();
    await plugin.service.access.importLegacyProfile(legacy.id, 'legacy-role', false);
    await plugin.service.access.importLegacyProfile(legacy.id, 'legacy-role', false);
    expect(await plugin.service.access.getPolicy('legacy-role')).toMatchObject({ enabled: false, runtimeActions: [] });
    await expect(plugin.service.access.importLegacyProfile(legacy.id, roleName, false)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('rejects a key when its user loses the role', async () => {
    const user = await app.db.getRepository('users').create({ values: { nickname: 'temporary' } });
    await app.db.getRepository('rolesUsers').create({ values: { userId: user.id, roleName } });
    const bound = app.authManager.jwt.sign({ userId: user.id, roleName }, { expiresIn: '1d' });
    expect((await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${bound}`)).status).toBe(200);
    await app.db.getRepository('rolesUsers').destroy({ filter: { userId: user.id, roleName } });
    expect([401, 403]).toContain(
      (await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${bound}`)).status,
    );
    await app.db.getRepository('users').destroy({ filterByTk: user.id });
    expect([401, 403]).toContain(
      (await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${bound}`)).status,
    );
  });

  it('authorizes AI tools from trusted context and ignores identity in model arguments', async () => {
    const policy = await plugin.service.access.getPolicy(roleName);
    await plugin.service.access.savePolicy({ ...policy, allowedPipelineIds: [77] });
    const pipelines = vi
      .spyOn(plugin.service, 'listPipelines')
      .mockResolvedValue([{ id: 77, name: 'tool-test', enabled: true, steps: [] } as PipelineDef]);
    const execute = vi.spyOn(plugin.service.pipelineExecutor, 'execute').mockResolvedValue({ id: 77 } as never);
    const status = vi
      .spyOn(plugin.service, 'getJobStatus')
      .mockResolvedValue({ id: 77, status: 'completed', finalResult: {} } as never);
    const registerTools = vi.fn();
    try {
      await createDynamicPipelineToolsProvider(plugin.service)({ registerTools });
      const tool = (
        registerTools.mock.calls[0][0] as Array<{
          invoke: (ctx: Context, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
        }>
      )[0];
      const args = { userId: 999, roleName: 'root', tenantId: 'forged', input: { text: 'example' } };
      const trusted = {
        state: { currentUser: { id: userId }, currentRole: roleName },
        get: () => '',
      } as unknown as Context;
      expect(await tool.invoke(trusted, args)).toMatchObject({ status: 'completed' });
      expect(execute).toHaveBeenCalledWith(
        77,
        { text: 'example' },
        [],
        userId,
        expect.objectContaining({
          principal: expect.objectContaining({ userId, roleName, tenantId: 'tenant-a', kind: 'ai_tool' }),
        }),
      );
      execute.mockClear();
      expect(await tool.invoke({ state: {}, get: () => '' } as unknown as Context, args)).toHaveProperty('error');
      expect(execute).not.toHaveBeenCalled();
      const choices = await app.agent().get('/docUnderstanding:getMyRoles').set('Authorization', `Bearer ${token}`);
      expect(choices.body.data).toEqual([{ roleName, tenantId: 'tenant-a' }]);
    } finally {
      pipelines.mockRestore();
      execute.mockRestore();
      status.mockRestore();
      await plugin.service.access.savePolicy(policy);
    }
  });

  it('reauthorizes a resumed pipeline and replaces the private actor snapshot', async () => {
    const policy = await plugin.service.access.getPolicy(roleName);
    await plugin.service.access.savePolicy({ ...policy, allowedPipelineIds: [77] });
    const resumeOperationHitl = vi.fn().mockResolvedValue(undefined);
    const originalAdapter = plugin.service.getWorkflowAdapter();
    plugin.service.registerWorkflowAdapter({ resumeOperationHitl } as never);
    const principal = await plugin.service.access.forIdentity(userId, roleName, 'nocobase_api_key');
    const job = await app.db.getRepository('doc_understanding_jobs').create({
      values: {
        tenantId: 'tenant-a',
        pipelineId: 77,
        correlationId: 'resume-parent',
        status: 'waiting_input',
      },
    });
    const repo = app.db.getRepository('doc_understanding_checkpoints');
    const parent = await repo.create({
      values: {
        scopeType: 'pipeline_input',
        scopeId: 'resume-parent',
        stepKey: 'input',
        payload: { input: {}, userId: 999, principal: { ...principal, userId: 999 } },
      },
    });
    await repo.create({
      values: {
        scopeType: 'operation',
        scopeId: 'resume-child',
        stepKey: 'input',
        payload: { input: {}, _parentJobId: job.id, _principal: { ...principal, userId: 999 } },
      },
    });
    await app.db.getRepository('doc_understanding_operations').create({
      values: {
        operationId: 'resume-child',
        tenantId: 'tenant-a',
        businessId: 'document-core',
        action: 'extract',
        state: 'WAITING_INPUT',
        stateVersion: 1,
        waitState: { waitId: 'review-1' },
      },
    });
    try {
      const response = await app
        .agent()
        .post('/api/du/v1/operations/resume-child/resume')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedStateVersion: 1, waitId: 'review-1', input: { approved: true } });
      expect(response.status, JSON.stringify(response.body)).toBe(202);
      expect(resumeOperationHitl).toHaveBeenCalled();
      await parent.reload();
      expect(parent.get('payload')).toMatchObject({ userId, principal: { userId, roleName, tenantId: 'tenant-a' } });
      expect(JSON.stringify(parent.get('payload'))).not.toContain(token);
    } finally {
      plugin.service.registerWorkflowAdapter(originalAdapter);
      await plugin.service.access.savePolicy(policy);
    }
  });

  it('lists existing NocoBase roles with DU policy status for admins and blocks non-admin tokens', async () => {
    const denied = await app.agent().get('/docUnderstanding:listRoles').set('Authorization', `Bearer ${token}`);
    expect(denied.status).toBe(403);

    const rootUser = await app.db.getRepository('users').findOne({ filter: { id: 1 } });
    const adminAgent = await app.agent().login(rootUser);
    const response = await adminAgent.get('/docUnderstanding:listRoles');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const rows = response.body.data as Array<{
      name: string;
      title: string;
      hasPolicy: boolean;
      enabled: boolean;
      tenantId: string | null;
    }>;
    const duRoleRow = rows.find((item) => item.name === roleName);
    expect(duRoleRow).toMatchObject({
      name: roleName,
      hasPolicy: true,
      enabled: true,
      tenantId: 'tenant-a',
    });

    // Mapped role policies table API returns ONLY mapped roles with bindings & active runtime actions
    const deniedMapped = await app
      .agent()
      .get('/docUnderstanding:listRolePolicies')
      .set('Authorization', `Bearer ${token}`);
    expect(deniedMapped.status).toBe(403);

    await app.db.getRepository('roles').create({ values: { name: 'du-temp-mapped', title: 'Temp Mapped Role' } });
    await plugin.service.access.savePolicy({
      roleName: 'du-temp-mapped',
      enabled: true,
      tenantId: 'tenant-temp',
      description: 'Invoice RPA reader',
      runtimeActions: ['read', 'executePipeline'],
      allowedBusinesses: ['document-core'],
      allowedActions: [],
      allowedPipelineIds: [],
      requestDefaults: {},
      lockedFields: [],
    });

    const mappedRes = await adminAgent.get('/docUnderstanding:listRolePolicies');
    expect(mappedRes.status, JSON.stringify(mappedRes.body)).toBe(200);
    const mappedRows = mappedRes.body.data as Array<{
      roleName: string;
      roleTitle: string;
      roleExists: boolean;
      enabled: boolean;
      tenantId: string;
      description: string;
      runtimeActions: string[];
      userCount: number;
      apiKeyCount: number;
    }>;
    expect(mappedRows.some((item) => item.roleName === 'root')).toBe(false);
    const primaryMapped = mappedRows.find((item) => item.roleName === roleName);
    expect(primaryMapped).toMatchObject({
      roleName,
      roleExists: true,
      enabled: true,
      tenantId: 'tenant-a',
    });
    expect(primaryMapped?.userCount).toBeGreaterThanOrEqual(1);
    expect(primaryMapped?.apiKeyCount).toBeGreaterThanOrEqual(1);

    const tempMapped = mappedRows.find((item) => item.roleName === 'du-temp-mapped');
    expect(tempMapped).toMatchObject({
      roleName: 'du-temp-mapped',
      roleTitle: 'Temp Mapped Role',
      roleExists: true,
      enabled: true,
      tenantId: 'tenant-temp',
      description: 'Invoice RPA reader',
    });
    expect(tempMapped?.runtimeActions).toEqual(expect.arrayContaining(['read', 'executePipeline']));

    // Quick toggle enable/disable
    const toggleOff = await adminAgent
      .post('/docUnderstanding:toggleRolePolicy')
      .send({ roleName: 'du-temp-mapped', enabled: false });
    expect(toggleOff.status, JSON.stringify(toggleOff.body)).toBe(200);
    expect(toggleOff.body.data).toEqual({ roleName: 'du-temp-mapped', enabled: false });

    // Delete mapping removes policy row AND strips DU runtime snippets from NocoBase role
    const deleted = await adminAgent.post('/docUnderstanding:deleteRolePolicy').send({ roleName: 'du-temp-mapped' });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(await plugin.service.access.getPolicy('du-temp-mapped')).toBeNull();
    const cleanedRole = await app.db.getRepository('roles').findOne({ filterByTk: 'du-temp-mapped' });
    const remainingSnippets = ((cleanedRole?.get('snippets') as string[]) || []).filter((s) =>
      s.includes('document-understanding.runtime.'),
    );
    expect(remainingSnippets).toEqual([]);
  });

  it('rejects revoked native credentials', async () => {
    const admin = await app.agent().login(await app.db.getRepository('users').findOne({ filterByTk: userId }));
    expect((await admin.resource('apiKeys').destroy({ filterByTk: keyId })).status).toBe(200);
    const response = await app.agent().get('/api/du/v1/operations').set('Authorization', `Bearer ${token}`);
    expect(response.status, JSON.stringify(response.body)).toBe(401);
  });
});
