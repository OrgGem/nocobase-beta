/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockServer, type MockServer } from '@nocobase/test';
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Plugin from '../plugin';
import DefaultWorkflowEngine from '../migrations/20261128000000-default-workflow-engine';
import RetireLegacyBuildQueue from '../migrations/20261130000000-retire-legacy-build-queue';
import { materializeBuildGuideInputSnapshot, readDocumentsWithMetadata } from '../actions/build';

function attachment(id: string, filename: string, mimetype: string, extname: string) {
  return { id, filename, mimetype, extname };
}

function sourceApp(documentParser?: Record<string, unknown>) {
  const get = vi.fn((name: string) => {
    if (name === '@nocobase/plugin-document-parser' || name === 'plugin-document-parser') return documentParser;
    return undefined;
  });
  return { app: { pm: { get }, log: { warn: vi.fn() }, db: {} as unknown }, get };
}

function sourceSpace(documents: unknown[]) {
  return { getDocuments: async () => documents };
}

describe('Build Guide workflow-only lifecycle and source safety', () => {
  let app: MockServer;
  let manager: ReturnType<MockServer['agent']>;
  let subscribeSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    app = await createMockServer({
      acl: true,
      skipSupervisor: true,
      plugins: [
        'field-sort',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'error-handler',
        'file-manager',
      ],
    });
    subscribeSpy = vi.spyOn(app.eventQueue, 'subscribe');
    await new Plugin(app, { name: 'plugin-build-guide-block' }).load();
    await app.db.sequelize.sync();
    await app.db.getRepository('roles').create({ values: { name: 'guide-lifecycle-manager', title: 'Manager' } });
    const user = await app.db
      .getRepository('users')
      .create({ values: { username: 'guide-lifecycle-manager', roles: ['guide-lifecycle-manager'] } });
    manager = await app.agent().login(user, 'guide-lifecycle-manager');
    app.acl.define({
      role: 'guide-lifecycle-manager',
      actions: {
        'aiBuildGuideSpaces:create': {},
        'aiBuildGuideSpaces:update': {},
        'aiBuildGuideSpaces:get': {},
        'aiBuildGuideSpaces:build': {},
        'aiBuildGuideRuns:getStatus': {},
        'aiBuildGuideRuns:cancel': {},
        'aiBuildGuideRuns:retry': {},
      },
    });
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
  });

  it('does not register any legacy event queue consumer on plugin load', () => {
    expect(subscribeSpy).not.toHaveBeenCalled();
  });

  it('rejects engine=legacy on Space mutations and defaults new Spaces to workflow', async () => {
    const rejectedCreate = await manager.resource('aiBuildGuideSpaces').create({
      values: { title: 'Legacy rejected', engine: 'legacy', llmService: 'svc', model: 'mdl' },
    });
    expect(rejectedCreate.status).toBe(403);

    const created = await manager.resource('aiBuildGuideSpaces').create({
      values: { title: 'Workflow space', llmService: 'svc', model: 'mdl' },
    });
    expect(created.status).toBe(200);
    const spaceId = created.body.data.id;
    expect((await app.db.getRepository('aiBuildGuideSpaces').findById(spaceId))?.get('engine')).toBe('workflow');

    const rejectedUpdate = await manager.resource('aiBuildGuideSpaces').update({
      filterByTk: spaceId,
      values: { engine: 'legacy' },
    });
    expect(rejectedUpdate.status).toBe(403);
  });

  it('migrates legacy Spaces, preserves completed publication, and settles interrupted legacy runs without touching active workflow runs', async () => {
    const spaceRepo = app.db.getRepository('aiBuildGuideSpaces');
    const runRepo = app.db.getRepository('aiBuildGuideRuns');
    const pageRepo = app.db.getRepository('aiBuildGuidePages');

    const completedLegacy = await spaceRepo.create({
      values: {
        title: 'Completed legacy guide',
        engine: 'legacy',
        status: 'completed',
        published: false,
        generatedHtml: '<p>legacy published</p>',
      },
    });

    const stuckLegacyRunId = randomUUID();
    const stuckLegacySpace = await spaceRepo.create({
      values: {
        title: 'Interrupted legacy rebuild',
        engine: 'legacy',
        status: 'building',
        buildPhase: 'running',
        buildRunId: stuckLegacyRunId,
        activeRunId: stuckLegacyRunId,
        latestRunId: stuckLegacyRunId,
        buildWorkerId: 'dead-worker',
        published: true,
        generatedHtml: '<p>keep existing html</p>',
      },
    });
    await runRepo.create({
      values: {
        id: stuckLegacyRunId,
        spaceId: String(stuckLegacySpace.get('id')),
        engine: 'legacy',
        status: 'running',
        stage: 'building_pages',
      },
    });
    const pendingPage = await pageRepo.create({
      values: { spaceId: String(stuckLegacySpace.get('id')), runId: stuckLegacyRunId, status: 'pending' },
    });

    const activeWorkflowRunId = randomUUID();
    const activeWorkflowSpace = await spaceRepo.create({
      values: {
        title: 'Active workflow build',
        engine: 'workflow',
        status: 'building',
        buildPhase: 'planning',
        buildRunId: activeWorkflowRunId,
        activeRunId: activeWorkflowRunId,
        latestRunId: activeWorkflowRunId,
      },
    });
    await runRepo.create({
      values: {
        id: activeWorkflowRunId,
        spaceId: String(activeWorkflowSpace.get('id')),
        engine: 'workflow',
        status: 'running',
        stage: 'planning',
      },
    });

    const completedPage = await pageRepo.create({
      values: { spaceId: String(completedLegacy.get('id')), runId: null, status: 'completed', published: false },
    });

    // Simulate an environment that already executed 20261128000000 before upgrading to 1.2.3.
    await new DefaultWorkflowEngine({ app, db: app.db }).up();
    await new RetireLegacyBuildQueue({ app, db: app.db }).up();

    const migratedCompleted = await spaceRepo.findById(completedLegacy.get('id'));
    expect(migratedCompleted?.get('engine')).toBe('workflow');
    expect(migratedCompleted?.get('published')).toBe(true);
    expect((await pageRepo.findById(completedPage.get('id')))?.get('published')).toBe(true);

    const settledSpace = await spaceRepo.findById(stuckLegacySpace.get('id'));
    expect(settledSpace?.get('engine')).toBe('workflow');
    expect(settledSpace?.get('status')).toBe('error');
    expect(settledSpace?.get('buildPhase')).toBe('failed');
    expect(settledSpace?.get('activeRunId')).toBeNull();
    expect(settledSpace?.get('buildWorkerId')).toBeNull();
    expect(settledSpace?.get('published')).toBe(true);
    expect(settledSpace?.get('generatedHtml')).toBe('<p>keep existing html</p>');

    const settledRun = await runRepo.findById(stuckLegacyRunId);
    expect(settledRun?.get('status')).toBe('failed');
    expect(settledRun?.get('errorCode')).toBe('BUILD_FAILED');
    expect((await pageRepo.findById(pendingPage.get('id')))?.get('status')).toBe('error');

    const legacyRetry = await manager.resource('aiBuildGuideRuns').retry({ filterByTk: stuckLegacyRunId });
    expect(legacyRetry.status).toBe(409);

    const untouchedWorkflowSpace = await spaceRepo.findById(activeWorkflowSpace.get('id'));
    expect(untouchedWorkflowSpace?.get('status')).toBe('building');
    expect(untouchedWorkflowSpace?.get('activeRunId')).toBe(activeWorkflowRunId);
    expect((await runRepo.findById(activeWorkflowRunId))?.get('status')).toBe('running');
  });

  it('rejects new builds without the workflow adapter without changing published output', async () => {
    const repo = app.db.getRepository('aiBuildGuideSpaces');
    const space = await repo.create({
      values: {
        title: 'Workflow required',
        engine: 'workflow',
        status: 'completed',
        published: true,
        generatedMarkdown: '# Existing guide',
        llmService: 'unused',
        model: 'unused',
      },
    });
    const response = await manager.resource('aiBuildGuideSpaces').build({ filterByTk: space.get('id') });
    expect(response.status).toBe(503);
    const unchanged = await repo.findById(space.get('id'));
    expect(unchanged?.get('status')).toBe('completed');
    expect(unchanged?.get('generatedMarkdown')).toBe('# Existing guide');
    expect(await app.db.getRepository('aiBuildGuideRuns').count({ filter: { spaceId: String(space.get('id')) } })).toBe(
      0,
    );
  });

  it('keeps published output visible through a failed rebuild and does not publish page-count-only data', async () => {
    const repo = app.db.getRepository('aiBuildGuideSpaces');
    const publishedSpace = await repo.create({
      values: {
        title: 'Published guide under rebuild',
        llmService: 'unused-test-service',
        model: 'unused-test-model',
        status: 'building',
        published: true,
        pageCount: 3,
        generatedHtml: '<p>previous guide</p>',
        generatedMarkdown: '# Previous guide',
      },
    });
    const visibleWhileBuilding = await manager
      .resource('aiBuildGuideSpaces')
      .getHtml({ filterByTk: publishedSpace.get('id') });
    expect(visibleWhileBuilding.status).toBe(200);
    expect(visibleWhileBuilding.text).toBe('<p>previous guide</p>');

    await publishedSpace.update({ status: 'error', buildPhase: 'failed', buildLog: 'BUILD_FAILED', activeRunId: null });
    const visibleAfterFailure = await manager
      .resource('aiBuildGuideSpaces')
      .getMarkdown({ filterByTk: publishedSpace.get('id') });
    expect(visibleAfterFailure.status).toBe(200);
    expect(visibleAfterFailure.text).toBe('# Previous guide');

    const partialSpace = await repo.create({
      values: {
        title: 'Partial first build',
        llmService: 'unused-test-service',
        model: 'unused-test-model',
        status: 'error',
        pageCount: 2,
        published: false,
      },
    });
    const deniedUnpublished = await manager
      .resource('aiBuildGuideSpaces')
      .getHtml({ filterByTk: partialSpace.get('id') });
    expect(deniedUnpublished.status).toBe(400);
  });

  it('returns only warning codes and counts from a private source snapshot', async () => {
    const space = await app.db.getRepository('aiBuildGuideSpaces').create({
      values: { title: 'warning status fixture', status: 'error' },
    });
    const runId = randomUUID();
    await app.db.getRepository('aiBuildGuideRuns').create({
      values: {
        id: runId,
        spaceId: String(space.get('id')),
        engine: 'workflow',
        status: 'failed',
        stage: 'failed',
        errorCode: 'BUILD_FAILED',
      },
    });
    await app.db.getRepository('aiBuildGuideRunArtifacts').create({
      values: {
        runId,
        artifactKey: 'input',
        payload: {
          sourceWarnings: [
            { code: 'SOURCE_READ_FAILED', documentId: 'private-id-a', filename: 'private-a.txt' },
            { code: 'SOURCE_READ_FAILED', documentId: 'private-id-b', filename: 'private-b.txt' },
            { code: 'SOURCE_UNSUPPORTED', documentId: 'private-id-c', filename: 'private-c.pdf' },
            { code: 'PRIVATE_ERROR', documentId: 'private-id-d', filename: 'private-d.txt' },
          ],
        },
      },
    });

    const response = await manager.resource('aiBuildGuideRuns').getStatus({ filterByTk: runId });
    expect(response.status).toBe(200);
    expect(response.body.data.sourceWarnings).toEqual([
      { code: 'SOURCE_READ_FAILED', count: 2 },
      { code: 'SOURCE_UNSUPPORTED', count: 1 },
    ]);
    expect(JSON.stringify(response.body.data)).not.toContain('private-');
  });
});

describe('Build Guide source extraction', () => {
  it('uses only readable text and reports safe warning codes for partial source failures', async () => {
    const parser = {
      fetchFileBuffer: async (_ctx: unknown, file: { id: string }) => {
        if (file.id === 'unreadable') throw new Error('private read error');
        return { buffer: Buffer.from('readable source text') };
      },
    };
    const { app } = sourceApp(parser);
    const result = await readDocumentsWithMetadata(
      app,
      sourceSpace([
        attachment('readable', 'readable.txt', 'text/plain', '.txt'),
        attachment('unreadable', 'unreadable.txt', 'text/plain', '.txt'),
      ]),
    );
    expect(result.documentsText).toContain('readable source text');
    expect(result.documentsText).not.toContain('unreadable.txt');
    expect(result.sourceWarnings).toMatchObject([{ code: 'SOURCE_READ_FAILED', documentId: 'unreadable' }]);
  });

  it('fails before provider resolution when every attached source is unsupported', async () => {
    const descriptor = {
      title: 'Unsupported source fixture',
      llmService: 'should-not-resolve',
      model: 'should-not-resolve',
      systemPrompt: '',
      outputFormat: 'html',
      targetChapterCount: 1,
      chapterGuidance: '',
      documents: [
        {
          id: 'pdf-1',
          updatedAt: '2026-11-12T00:00:00.000Z',
          filename: 'manual.pdf',
          mimetype: 'application/pdf',
          extname: '.pdf',
        },
      ],
    };
    const attachmentRow = {
      id: 'pdf-1',
      updatedAt: new Date(descriptor.documents[0].updatedAt),
      filename: 'manual.pdf',
      mimetype: 'application/pdf',
      extname: '.pdf',
    };
    const db = {
      getRepository(name: string) {
        if (name === 'attachments') {
          return {
            findOne: async () => ({ get: (field: string) => attachmentRow[field as keyof typeof attachmentRow] }),
          };
        }
        throw new Error(`Unexpected repository ${name}`);
      },
    };
    const { app, get } = sourceApp();
    app.db = db;
    await expect(materializeBuildGuideInputSnapshot(app, descriptor)).rejects.toMatchObject({
      code: 'SOURCE_NO_USABLE_TEXT',
    });
    expect(get).not.toHaveBeenCalledWith('ai');
  });

  it.each(['[Attachment: guide.pdf — no parser available]', '<document_indexed query="look up document contents">'])(
    'does not treat parser instructions as extracted content: %s',
    async (parserOutput) => {
      const route = vi.fn(async () => ({ content: { type: 'text', text: parserOutput } }));
      const { app } = sourceApp({ parseRouter: { route } });
      await expect(
        readDocumentsWithMetadata(app, sourceSpace([attachment('pdf-2', 'guide.pdf', 'application/pdf', '.pdf')])),
      ).rejects.toMatchObject({ code: 'SOURCE_NO_USABLE_TEXT' });
      expect(route).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the structured parser API and treats handled=false as unreadable', async () => {
    const parseAttachment = vi.fn(async (_ctx: unknown, _file: unknown, options: { useCase: string }) => {
      expect(options.useCase).toBe('api');
      return { handled: false, text: '', attempts: [] };
    });
    const { app } = sourceApp({ documentParseService: { parseAttachment } });
    await expect(
      readDocumentsWithMetadata(app, sourceSpace([attachment('pdf-3', 'guide.pdf', 'application/pdf', '.pdf')])),
    ).rejects.toMatchObject({ code: 'SOURCE_NO_USABLE_TEXT' });
    expect(parseAttachment).toHaveBeenCalledTimes(1);
  });
});
