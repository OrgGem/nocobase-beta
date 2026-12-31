/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createMockServer, type MockServer } from '@nocobase/test';

import { sourceItemFilter } from '../../common/search';
import PluginSkillRegistryServer from '../plugin';

describe('Skill Registry public catalog search', () => {
  let app: MockServer | undefined;
  let storagePath = '';
  const originalStoragePath = process.env.SKILL_REGISTRY_STORAGE_PATH;
  const originalPublicEnabled = process.env.SKILL_REGISTRY_PUBLIC_ENABLED;
  const originalRateLimitStore = process.env.SKILL_REGISTRY_RATE_LIMIT_STORE;

  beforeAll(async () => {
    storagePath = mkdtempSync(join(tmpdir(), 'skill-registry-search-'));
    process.env.SKILL_REGISTRY_STORAGE_PATH = storagePath;
    process.env.SKILL_REGISTRY_PUBLIC_ENABLED = 'true';
    delete process.env.SKILL_REGISTRY_RATE_LIMIT_STORE;
    app = await createMockServer({
      acl: true,
      registerActions: true,
      plugins: [
        'field-sort',
        'system-settings',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'error-handler',
        [PluginSkillRegistryServer, { name: 'skill-registry' }],
      ],
    });

    const digest = `sha256:${'a'.repeat(64)}`;
    const manifestDigest = `sha256:${'b'.repeat(64)}`;
    const artifacts = app.db.getRepository('skillRegistryArtifacts');
    const packages = app.db.getRepository('skillRegistryPackages');
    const versions = app.db.getRepository('skillRegistryVersions');

    const seeds = [
      {
        namespace: 'orggem',
        slug: 'gen-doc-ppt-master',
        displayName: 'PPT Generator',
        description: 'Generates ppt documents',
        tags: ['ppt'],
        digestSeed: 'a',
        manifestSeed: 'b',
      },
      {
        namespace: 'acme',
        slug: 'report-builder',
        displayName: 'Report Builder',
        description: 'Builds quarterly reports',
        tags: ['report'],
        digestSeed: 'c',
        manifestSeed: 'd',
      },
    ];

    for (const [index, seed] of seeds.entries()) {
      const artifactDigest = `sha256:${seed.digestSeed.repeat(64)}`;
      const manifestDigest = `sha256:${seed.manifestSeed.repeat(64)}`;
      const artifact = await artifacts.create({
        values: {
          digest: artifactDigest,
          storageDriver: 'filesystem',
          storageKey: `sha256/${seed.digestSeed}${seed.digestSeed}/${artifactDigest.slice('sha256:'.length)}.zip`,
          format: 'zip',
          contentType: 'application/zip',
          sizeBytes: 10,
          expandedSizeBytes: 20,
          manifestDigest,
          verificationStatus: 'verified',
        },
      });
      const pkg = await packages.create({
        values: {
          namespace: seed.namespace,
          slug: seed.slug,
          displayName: seed.displayName,
          description: seed.description,
          tags: seed.tags,
          visibility: 'public',
          status: 'published',
          defaultChannel: 'stable',
          publishedAt: new Date(`2026-08-0${index + 1}T00:00:00.000Z`),
        },
      });
      await versions.create({
        values: {
          packageId: pkg.get('id'),
          version: '1.0.0',
          channel: 'stable',
          status: 'published',
          sourceRevision: `rev-${index + 1}`,
          candidateDigest: artifactDigest,
          manifest: {},
          manifestDigest,
          runtime: 'node',
          entrypoint: 'index.js',
          artifactId: artifact.get('id'),
          artifactDigest,
          publishedAt: new Date(`2026-08-0${index + 1}T00:00:00.000Z`),
        },
      });
    }
  });

  afterAll(async () => {
    await app?.destroy();
    if (storagePath) {
      rmSync(storagePath, { recursive: true, force: true });
    }
    if (originalStoragePath === undefined) {
      delete process.env.SKILL_REGISTRY_STORAGE_PATH;
    } else {
      process.env.SKILL_REGISTRY_STORAGE_PATH = originalStoragePath;
    }
    if (originalPublicEnabled === undefined) {
      delete process.env.SKILL_REGISTRY_PUBLIC_ENABLED;
    } else {
      process.env.SKILL_REGISTRY_PUBLIC_ENABLED = originalPublicEnabled;
    }
    if (originalRateLimitStore === undefined) {
      delete process.env.SKILL_REGISTRY_RATE_LIMIT_STORE;
    } else {
      process.env.SKILL_REGISTRY_RATE_LIMIT_STORE = originalRateLimitStore;
    }
  });

  const requireApp = (): MockServer => {
    if (!app) {
      throw new Error('Skill Registry MockServer was not initialized.');
    }
    return app;
  };

  it('lists the full catalog anonymously', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:list');
    expect(response.status).toBe(200);
    expect(response.body.data.map((row: { name: string }) => row.name).sort()).toEqual([
      'acme/report-builder',
      'orggem/gen-doc-ppt-master',
    ]);
    expect(response.body.meta).toEqual({ nextCursor: null });
  });

  it('searches the catalog anonymously by keyword', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:list?q=ppt');
    expect(response.status).toBe(200);
    expect(response.body.data.map((row: { name: string }) => row.name)).toEqual(['orggem/gen-doc-ppt-master']);
  });

  it('searches the catalog anonymously by namespace/slug identity', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:list?q=acme/report');
    expect(response.status).toBe(200);
    expect(response.body.data.map((row: { name: string }) => row.name)).toEqual(['acme/report-builder']);
  });

  it('returns an empty page when nothing matches', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:list?q=does-not-exist');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
    expect(response.body.meta).toEqual({ nextCursor: null });
  });

  it('searches the catalog as an authenticated user', async () => {
    const server = requireApp();
    const user = await server.db.getRepository('users').create({ values: { nickname: 'Searcher' } });
    const agent = await server.agent().login(user);
    const response = await agent.get('/skillRegistryPublic:list?q=report');
    expect(response.status).toBe(200);
    expect(response.body.data.map((row: { name: string }) => row.name)).toEqual(['acme/report-builder']);
  });

  it('returns package metadata anonymously', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:get?package=orggem/gen-doc-ppt-master');
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      name: 'orggem/gen-doc-ppt-master',
      displayName: 'PPT Generator',
      latest: { version: '1.0.0', channel: 'stable' },
    });
  });

  it('returns a 404 for unknown packages anonymously', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:get?package=orggem/missing');
    expect(response.status).toBe(404);
  });

  it('lists version history anonymously', async () => {
    const server = requireApp();
    const response = await server.agent().get('/skillRegistryPublic:versions?package=orggem/gen-doc-ppt-master');
    expect(response.status).toBe(200);
    expect(response.body.data.map((row: { version: string }) => row.version)).toEqual(['1.0.0']);
    expect(response.body.meta).toEqual({ nextCursor: null });
  });

  it('searches published packages without a source and preserves OR branches on the source tab', async () => {
    const server = requireApp();
    const user = await server.db.getRepository('users').findOne({ sort: ['id'] });
    const agent = await server.agent().login(user);
    const packages = server.db.getRepository('skillRegistryPackages');
    const pkg = await packages.findOne({ filter: { slug: 'report-builder' } });
    const source = await server.db.getRepository('skillRegistrySources').create({
      values: { name: 'Compiled catalog', providerType: 'skill-hub', namespace: 'acme' },
    });
    await server.db.getRepository('skillRegistrySourceItems').create({
      values: {
        sourceId: source.id,
        packageId: pkg.id,
        externalKey: 'reports/entry.md',
        displayName: 'Local title',
        state: 'published',
        sourceRevision: 'rev-2',
        candidateDigest: `sha256:${'c'.repeat(64)}`,
        lastSeenAt: new Date(),
      },
    });
    const sourceSearch = (q: string, state = 'published') =>
      agent
        .get('/skillRegistrySourceItems:list')
        .query({ filter: sourceItemFilter(q, state), appends: ['source', 'package', 'package.latestStableVersion'] });
    for (const q of ['report-builder', 'acme/report', 'Report Builder', 'quarterly', 'acme']) {
      const catalog = await agent.get('/skillRegistryAdmin:listCatalog').query({ q });
      expect(catalog.status).toBe(200);
      expect(catalog.body.data.map((row: { slug: string }) => row.slug)).toEqual(['report-builder']);
      expect(catalog.headers['cache-control']).toContain('no-store');
      const sourceResult = await sourceSearch(q);
      expect(sourceResult.body.data).toHaveLength(1);
    }
    for (const q of ['Compiled catalog', 'reports/entry.md', 'Local title']) {
      expect((await sourceSearch(q)).body.data).toHaveLength(1);
    }
    expect((await sourceSearch('report', 'ready')).body.data).toHaveLength(0);
    expect((await sourceSearch('ppt')).body.data).toHaveLength(0);
    const published = await agent.get('/skillRegistryAdmin:listCatalog?q=ppt');
    expect(published.body.data[0].slug).toBe('gen-doc-ppt-master');
    expect((await agent.get('/skillRegistryAdmin:listCatalog?scope=unknown')).status).toBe(400);
    expect((await agent.get('/skillRegistryAdmin:listCatalog?pageSize=101')).status).toBe(400);
    expect([401, 403]).toContain((await server.agent().get('/skillRegistryAdmin:listCatalog')).status);
  });

  it('paginates owned and shared packages across channels, applies revocation and excludes yanked versions', async () => {
    const server = requireApp();
    const users = server.db.getRepository('users');
    const owner = await server.agent().login(await users.findOne({ sort: ['id'] }));
    await server.db.getRepository('roles').create({
      values: {
        name: 'registry-reader',
        title: 'Registry reader',
        snippets: ['pm.skill-registry.read'],
      },
    });
    const reader = await users.create({
      values: { nickname: 'Reader', username: 'registry-reader', roles: ['registry-reader'] },
    });
    const other = await server.agent().login(reader, 'registry-reader');
    const create = async (slug: string, visibility = 'shared', namespace = 'demo') => {
      const res = await owner.post('/skillRegistryAdmin:createMarkdown').send({
        namespace,
        slug,
        displayName: slug,
        description: 'Catalog test',
        content: '# Test ' + slug,
        visibility,
      });
      expect(res.status).toBe(200);
      return res.body.data.id;
    };
    const publish = (markdownSkillId: number, channel: string, version = '1.0.0') =>
      owner.post('/skillRegistryAdmin:publishMarkdown').send({ markdownSkillId, channel, version });
    const shared = await create('weekly');
    const personal = await create('private-entry', 'private');
    expect((await publish(shared, 'beta')).status).toBe(200);
    expect((await publish(shared, 'stable')).status).toBe(409);
    expect((await publish(personal, 'stable')).status).toBe(200);
    expect((await publish(personal, 'beta', '1.1.0')).status).toBe(200);
    const mine = '/skillRegistryAdmin:listCatalog?scope=mineAndShared';
    const first = await owner.get(mine + '&pageSize=1');
    const second = await owner.get(mine + '&pageSize=1&page=2');
    expect(first.body.meta).toMatchObject({ page: 1, pageSize: 1, count: 2 });
    expect(first.body.data).toHaveLength(1);
    expect(second.body.data).toHaveLength(1);
    const rows = [...first.body.data, ...second.body.data];
    expect(rows.find((row) => row.slug === 'private-entry').latest.channel).toBe('stable');
    const weekly = rows.find((row) => row.slug === 'weekly');
    expect(weekly.latest.channel).toBe('beta');
    const pages = [];
    for (const page of [1, 2]) {
      const result = await owner.post('/skillRegistryAdmin:listMyMarkdownSkills').send({ page, pageSize: 1 });
      expect(result.body.data.data).toHaveLength(1);
      pages.push(result.body.data.data[0].id);
    }
    expect(new Set(pages).size).toBe(2);
    const draft = await create('draft-entry');
    const drafts = await owner.post('/skillRegistryAdmin:listMyMarkdownSkills').send({ q: 'demo/draft' });
    expect(drafts.body.data.meta.count).toBe(1);
    expect(drafts.body.data.data[0].id).toBe(draft);
    expect((await owner.get(mine + '&q=draft')).body.data).toEqual([]);
    expect((await other.get(mine)).body.data).toEqual([]);
    const grant = await owner
      .post('/skillRegistryAdmin:shareMarkdown')
      .send({ markdownSkillId: shared, userId: reader.id });
    expect(grant.status).toBe(200);
    expect((await other.get(mine)).body.data.map((row: { slug: string }) => row.slug)).toEqual(['weekly']);
    expect((await other.get('/skillRegistryAdmin:listCatalog?q=private-entry')).body.data).toEqual([]);
    expect((await owner.get('/skillRegistryPublic:list?q=private-entry')).body.data).toEqual([]);
    const detail = () => other.post('/skillRegistryAdmin:getCatalogSkillDetail').send({ packageId: weekly.id });
    const versions = () =>
      other.get('/skillRegistryVersions:list').query({ filter: JSON.stringify({ packageId: weekly.id }) });
    expect((await detail()).status).toBe(200);
    expect((await versions()).body.data).toHaveLength(1);
    const revoke = await owner
      .post('/skillRegistryAdmin:updateMarkdown')
      .send({ markdownSkillId: shared, visibility: 'private' });
    expect(revoke.status).toBe(200);
    expect((await other.get(mine)).body.data).toEqual([]);
    expect((await detail()).status).toBe(404);
    expect((await versions()).body.data).toHaveLength(0);
    const yank = await owner
      .post('/skillRegistryAdmin:yank')
      .send({ versionId: weekly.latest.id, reason: 'Withdrawn' });
    expect(yank.status).toBe(200);
    expect((await publish(shared, 'beta')).status).toBe(409);
    expect((await owner.get(mine)).body.meta.count).toBe(1);
    const collision = await create('report-builder', 'shared', 'acme');
    expect((await publish(collision, 'stable', '2.0.0')).status).toBe(409);
    expect((await owner.get('/skillRegistryPublic:list?q=report-builder')).body.data).toHaveLength(1);
  });
});
