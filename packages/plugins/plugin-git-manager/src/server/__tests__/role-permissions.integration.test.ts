/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACL } from '@nocobase/acl';
import type { Model } from '@nocobase/database';
import { createMockServer, type MockServer } from '@nocobase/test';
import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import PluginGitManagerServer from '../plugin';
import * as subtreeActions from '../actions/subtree';
import { GitReviewService } from '../services/review-service';
import MigrateRepositoryAclToMain from '../migrations/20261209000000-migrate-repository-acl-to-main';

// Every database connection in this suite is explicitly confined to a temporary SQLite file.
describe('Repository permission persistence and management', () => {
  let app: MockServer;
  let manager: ReturnType<MockServer['agent']>;
  let reader: ReturnType<MockServer['agent']>;
  let repositoryId: number;
  let otherId: number;
  let fixture: string;

  beforeAll(async () => {
    vi.spyOn(subtreeActions, 'recoverStuckSubtreeRuns').mockResolvedValue(undefined);
    vi.spyOn(GitReviewService.prototype, 'start').mockImplementation(() => undefined);
    fixture = mkdtempSync(join(tmpdir(), 'git-manager-acl-'));
    app = await createMockServer({
      database: { dialect: 'sqlite', storage: join(fixture, 'acl.sqlite') },
      acl: true,
      registerActions: true,
      pubSubManager: { channelPrefix: 'git-permission-tests' },
      plugins: [
        'field-sort',
        'system-settings',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'collection-manager',
        'error-handler',
        [PluginGitManagerServer, { name: 'plugin-git-manager' }],
      ],
    });
    await app.db.getRepository('roles').create({ values: { name: 'git-permission-admin', snippets: ['pm.*'] } });
    await app.db
      .getRepository('roles')
      .create({ values: { name: 'git-permission-reader', snippets: ['pm.plugin-git-manager.read'] } });
    manager = await app.agent().login(
      await app.db.getRepository('users').create({
        values: { roles: ['git-permission-admin'] },
      }),
      'git-permission-admin',
    );
    reader = await app.agent().login(
      await app.db.getRepository('users').create({
        values: { roles: ['git-permission-reader'] },
      }),
      'git-permission-reader',
    );
    for (const name of ['selected', 'other']) {
      const repository = await app.db.getRepository('gitRepositories').create({
        values: { name, repoUrl: `https://example.invalid/${name}.git`, localPath: name },
      });
      if (name === 'selected') repositoryId = repository.get('id');
      else otherId = repository.get('id');
    }
  }, 60_000);

  afterAll(async () => {
    await app?.destroy();
    vi.restoreAllMocks();
    for (const file of readdirSync(fixture)) unlinkSync(join(fixture, file));
    rmdirSync(fixture);
  });

  async function save(roleName: string, read: number[], write: number[] = []) {
    const response = await manager
      .post('/gitManager:updateRolePermissions')
      .send({ roleName, values: { read, write } });
    return response;
  }

  it('persists complete resources, broadcasts them, and keeps the role editor usable', async () => {
    const sync = vi.spyOn(app.pm.get('data-source-manager'), 'sendSyncMessage');
    try {
      expect((await save('git-permission-admin', [repositoryId])).status).toBe(200);
      expect((await save('git-permission-admin', [repositoryId])).status).toBe(200);
      const response = await manager.get('/gitManager:rolePermissions').query({ roleName: 'git-permission-admin' });
      expect(response.status).toBe(200);
      expect(response.body.data.read).toEqual([repositoryId]);
      expect(response.body.data.repositories.map((row: { id: number }) => row.id)).toEqual(
        expect.arrayContaining([repositoryId, otherId]),
      );
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'syncRoleResource',
          roleName: 'git-permission-admin',
          dataSourceKey: 'main',
          resourceName: 'gitManager',
        }),
        expect.anything(),
      );
      expect(await app.db.getRepository('rolesResources').count({ filter: { roleName: 'git-permission-admin' } })).toBe(
        0,
      );
      const list = await manager.get('/gitRepositories:list');
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ id: repositoryId, name: 'selected', localPath: 'selected' });
      expect((await manager.get('/gitReviewFlows:list')).status).toBe(200);
    } finally {
      sync.mockRestore();
    }
  });

  it('keeps configuration snippets and independently restricts ordinary readers', async () => {
    expect((await manager.get('/gitAccounts:list')).status).toBe(200);
    const created = await manager.post('/gitRepositories:create').send({
      name: 'configured',
      repoUrl: 'https://example.invalid/configured.git',
      localPath: 'configured',
    });
    expect(created.status).toBe(200);
    expect((await save('git-permission-reader', [repositoryId])).status).toBe(200);
    expect((await reader.get('/gitRepositories:list')).body.data.map((row: { id: number }) => row.id)).toEqual([
      repositoryId,
    ]);
    expect((await reader.get('/gitAccounts:list')).status).toBe(403);
    expect((await reader.get('/gitManager:rolePermissions').query({ roleName: 'git-permission-reader' })).status).toBe(
      403,
    );
    expect(
      (
        await reader.post('/gitManager:updateRolePermissions').send({
          roleName: 'git-permission-reader',
          values: { read: [repositoryId], write: [] },
        })
      ).status,
    ).toBe(403);
  });

  it('retains empty scopes and allows the administrator to select repositories again', async () => {
    expect((await save('git-permission-admin', [])).status).toBe(200);
    expect((await manager.get('/gitRepositories:list')).body.data).toEqual([]);
    const permissions = await manager.get('/gitManager:rolePermissions').query({ roleName: 'git-permission-admin' });
    expect(permissions.status).toBe(200);
    expect(permissions.body.data.read).toEqual([]);
    expect(permissions.body.data.repositories.length).toBeGreaterThanOrEqual(2);
    expect((await save('git-permission-admin', [repositoryId])).status).toBe(200);
  });

  it('loads the same scopes into a fresh ACL and through the cluster sync receiver', async () => {
    const expected = app.acl.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' });
    const fresh = new ACL();
    const storedRole = await app.db.getRepository('dataSourcesRoles').findOne({
      filter: { roleName: 'git-permission-admin', dataSourceKey: 'main' },
    });
    await storedRole.writeToAcl({ acl: fresh });
    expect(fresh.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' })).toEqual(
      expected,
    );
    app.acl.getRole('git-permission-admin').revokeResource('gitManager');
    await app.pm.get('data-source-manager').handleSyncMessage({
      type: 'syncRoleResource',
      roleName: 'git-permission-admin',
      dataSourceKey: 'main',
      resourceName: 'gitManager',
    });
    expect(app.acl.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' })).toEqual(
      expected,
    );
    await app.restart();
    expect(app.acl.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' })).toEqual(
      expected,
    );
    expect((await manager.get('/gitManager:rolePermissions').query({ roleName: 'git-permission-admin' })).status).toBe(
      200,
    );
  }, 60_000);

  it('rolls back a failed persistence operation without changing the active ACL', async () => {
    const before = app.acl.can({ role: 'git-permission-admin', resource: 'gitRepositories', action: 'list' });
    const resource = await app.db.getRepository('dataSourcesRolesResources').findOne({
      filter: { roleName: 'git-permission-admin', dataSourceKey: 'main', name: 'gitRepositories' },
    });
    const actions = await app.db.getRepository('dataSourcesRolesResourcesActions').find({
      filter: { rolesResourceId: resource.get('id') },
      appends: ['scope'],
    });
    const snapshot = actions.map((action) => action.toJSON());
    const scopes = app.db.getRepository('dataSourcesRolesResourcesScopes');
    const updateScope = scopes.update.bind(scopes);
    const create = vi
      .spyOn(scopes, 'update')
      .mockImplementationOnce(updateScope)
      .mockRejectedValueOnce(new Error('test storage failure'));
    try {
      expect((await save('git-permission-admin', [otherId])).status).toBe(500);
    } finally {
      create.mockRestore();
    }
    const after = await app.db.getRepository('dataSourcesRolesResourcesActions').find({
      filter: { rolesResourceId: resource.get('id') },
      appends: ['scope'],
    });
    expect(after.map((action) => action.toJSON())).toEqual(snapshot);
    expect(app.acl.can({ role: 'git-permission-admin', resource: 'gitRepositories', action: 'list' })).toEqual(before);
  });

  it('preserves explicitly configured fields and scopes used by other actions', async () => {
    const resource = await app.db.getRepository('dataSourcesRolesResources').findOne({
      filter: { roleName: 'git-permission-reader', dataSourceKey: 'main', name: 'gitRepositories' },
    });
    const actions = app.db.getRepository('dataSourcesRolesResourcesActions');
    const action = await actions.findOne({ filter: { rolesResourceId: resource.get('id'), name: 'list' } });
    const scopeId = action.get('scopeId');
    await actions.create({
      values: { rolesResourceId: resource.get('id'), name: 'export', scopeId, fields: ['name'] },
    });
    await actions.update({ filterByTk: action.get('id'), values: { fields: ['name'] } });
    expect((await save('git-permission-reader', [otherId])).status).toBe(200);
    const stored = await actions.findOne({ filterByTk: action.get('id') });
    expect(stored.get('fields')).toEqual(['name']);
    expect(stored.get('scopeId')).not.toEqual(scopeId);
    const original = await app.db.getRepository('dataSourcesRolesResourcesScopes').findOne({ filterByTk: scopeId });
    expect(original.get('scope')).toEqual({ $and: [{ id: { $in: [repositoryId] } }] });
  });

  it('migrates legacy scopes and fields once, preserving main-data-source overrides', async () => {
    await app.db.getRepository('roles').create({ values: { name: 'git-legacy-role', snippets: ['pm.*'] } });
    const old = await app.db.getRepository('rolesResources').create({
      values: { roleName: 'git-legacy-role', name: 'gitRepositories', usingActionsConfig: true },
    });
    const scope = await app.db.getRepository('rolesResourcesScopes').create({
      values: { scope: { $and: [{ id: { $in: [repositoryId] } }] } },
    });
    for (const name of ['list', 'get']) {
      await app.db.getRepository('rolesResourcesActions').create({
        values: {
          rolesResourceId: old.get('id'),
          name,
          fields: name === 'list' ? [] : ['name'],
          scopeId: scope.get('id'),
        },
      });
    }
    const migration = new MigrateRepositoryAclToMain({
      db: app.db,
      queryInterface: app.db.sequelize.getQueryInterface(),
      sequelize: app.db.sequelize,
    });
    migration.context.app = app;
    await migration.up();
    const migrated = await app.db.getRepository('dataSourcesRolesResources').findOne({
      filter: { roleName: 'git-legacy-role', dataSourceKey: 'main', name: 'gitRepositories' },
      appends: ['actions', 'actions.scope'],
    });
    const actions = migrated.get('actions') as Model[];
    expect(actions.find((action) => action.get('name') === 'list').get('fields')).toBeNull();
    expect(actions.find((action) => action.get('name') === 'get').get('fields')).toEqual(['name']);
    expect((actions[0].get('scope') as Model).get('scope')).toEqual(scope.get('scope'));
    expect(actions.map((action) => action.get('name'))).toEqual(
      expect.arrayContaining(['create', 'update', 'destroy']),
    );
    await app.db.getRepository('dataSourcesRolesResourcesActions').update({
      filterByTk: actions.find((action) => action.get('name') === 'list').get('id'),
      values: { fields: ['repoUrl'] },
    });
    const snapshot = (
      await app.db.getRepository('dataSourcesRolesResources').findOne({
        filterByTk: migrated.get('id'),
        appends: ['actions', 'actions.scope'],
      })
    ).toJSON();
    await migration.up();
    expect(
      (
        await app.db.getRepository('dataSourcesRolesResources').findOne({
          filterByTk: migrated.get('id'),
          appends: ['actions', 'actions.scope'],
        })
      ).toJSON(),
    ).toEqual(snapshot);
    const count = await app.db.getRepository('dataSourcesRolesResources').count({
      filter: { roleName: 'git-legacy-role', name: 'gitRepositories', dataSourceKey: 'main' },
    });
    expect(count).toBe(1);
  });
  it('preserves an explicit configuration denial when editing repository scope', async () => {
    const roleName = 'git-explicit-config-denial';
    await app.db.getRepository('roles').create({ values: { name: roleName, snippets: ['pm.*'] } });
    await app.db.getRepository('dataSourcesRolesResources').create({
      values: { roleName, dataSourceKey: 'main', name: 'gitRepositories', usingActionsConfig: true },
    });
    expect((await save(roleName, [repositoryId])).status).toBe(200);
    expect(app.acl.can({ role: roleName, resource: 'gitRepositories', action: 'create' })).toBeNull();
    const agent = await app
      .agent()
      .login(await app.db.getRepository('users').create({ values: { roles: [roleName] } }), roleName);
    expect((await agent.post('/gitRepositories:create').send({ name: 'not-granted' })).status).toBe(403);
  });

  it('reuses private scopes on repeated saves and leaves malformed updates unchanged', async () => {
    const before = await app.db.getRepository('dataSourcesRolesResourcesScopes').count();
    expect((await save('git-permission-admin', [repositoryId])).status).toBe(200);
    expect(await app.db.getRepository('dataSourcesRolesResourcesScopes').count()).toBe(before);
    const invalid = await manager.post('/gitManager:updateRolePermissions').send({
      roleName: 'git-permission-admin',
      values: { read: 'invalid', write: [] },
    });
    expect(invalid.status).toBe(400);
    expect(await app.db.getRepository('dataSourcesRolesResourcesScopes').count()).toBe(before);
  });

  it('restores persisted ACL in a new application on the same SQLite database', async () => {
    const permission = app.acl.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' });
    const oldAcl = app.acl;
    const options = { ...app.options, database: app.db.options, skipInstall: true };
    await app.destroy();
    app = await createMockServer(options);
    expect(app.acl).not.toBe(oldAcl);
    expect(app.acl.can({ role: 'git-permission-admin', resource: 'gitManager', action: 'fileContent' })).toEqual(
      permission,
    );
    const user = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'git-permission-admin' } });
    manager = await app.agent().login(user, 'git-permission-admin');
    expect((await manager.get('/gitRepositories:list')).body.data.map((row: { id: number }) => row.id)).toEqual([
      repositoryId,
    ]);
    expect((await save('git-permission-admin', [repositoryId])).status).toBe(200);
  }, 60_000);
});
