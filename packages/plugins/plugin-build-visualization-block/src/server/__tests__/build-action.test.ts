/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { getApp } from '@nocobase/plugin-workflow-test';
import { Instruction, JOB_STATUS, type WorkflowModel } from '@nocobase/plugin-workflow';
import { vi } from 'vitest';
import { requestBuild } from '../workflow-domain';
import { WORKFLOW_KEY, RUNS_COLLECTION } from '../../shared/workflow';

import type { Context, Next } from '@nocobase/actions';
import type { MockServer } from '@nocobase/test';

import { COLLECTION_NAME } from '../../shared/constants';
import { build } from '../actions/build';
import PluginBuildVisualizationBlockServer from '../plugin';
import { buildVisualizationBlockTool } from '../tools';

/**
 * Integration tests for the build action and native workflow pipeline.
 *
 * Coverage:
 * - Req 10.1 — the `build` action creates a `queued` record and returns
 *   immediately (the UI never blocks on generation).
 * - Input rejection — empty collections, empty/whitespace requirement, and a
 *   missing llmService/model are all rejected with 400 before any record is
 *   created.
 * - Req 13.2 — per-collection `list` permission is enforced; a role without it
 *   is denied with 403.
 * - Req 5.5 / 5.6 / 12.1 — the worker pipeline is driven end-to-end against a
 *   stubbed AI provider for three provider outputs (valid BlockSpec, garbage
 *   text, and a throwing invocation), asserting the build always reaches a
 *   `completed`, never-broken state with the correct `usedFallback` flag.
 *
 * NOTE: server tests must NOT run in parallel (they share a database) — run
 * this file on its own with `yarn test <path> --run`.
 */

/** A simple, deterministic collection the pipeline introspects/generates over. */
const TEST_COLLECTION = 'tvizPosts';

/** The minimal record shape we read back off a build record model instance. */
interface BuildRecordView {
  id: number | string;
  status: string;
  buildPhase: string;
  usedFallback: boolean;
  blockSchema: unknown;
  blockSpec: unknown;
  errorMessage: string | null;
  buildLog: string | null;
}

/** The stubbed AI provider chat model surface (`app.pm.get('ai')`). */
interface ChatModelStub {
  invoke: (messages: unknown[]) => Promise<{ content: unknown }>;
}
interface AiPluginStub {
  aiManager: {
    getLLMService: (args: unknown) => Promise<{ provider: { chatModel: ChatModelStub } }>;
  };
}

/** Records the `(status, message)` of the first `ctx.throw(...)` call. */
interface ThrownRecord {
  status?: number;
  message?: string;
}

const noopNext: Next = async () => {};

/**
 * Build a hand-rolled action `ctx` for invoking `build(ctx, next)` directly
 * (no HTTP layer). `ctx.throw` records the status then throws, mirroring Koa.
 */
function makeCtx(opts: {
  values: Record<string, unknown>;
  currentRoles: string[];
  app: unknown;
  db?: unknown;
  userId?: number | null;
}): {
  ctx: Context;
  thrown: ThrownRecord;
  getBody: () => { id?: unknown; status?: string; buildPhase?: string } | undefined;
} {
  const thrown: ThrownRecord = {};
  const ctx = {
    app: opts.app,
    db: opts.db,
    action: { params: { values: opts.values } },
    state: { currentRoles: opts.currentRoles },
    auth: { user: { id: opts.userId ?? null } },
    t: (text: string) => text,
    throw: (status: number, message?: string) => {
      if (thrown.status === undefined) {
        thrown.status = status;
        thrown.message = message;
      }
      const error = new Error(message ?? `HTTP ${status}`) as Error & { status?: number };
      error.status = status;
      throw error;
    },
    body: undefined as unknown,
  };
  return {
    ctx: ctx as unknown as Context,
    thrown,
    getBody: () => (ctx as unknown as { body?: { id?: unknown; status?: string; buildPhase?: string } }).body,
  };
}

describe('plugin-build-visualization-block build action + pipeline', () => {
  let app: MockServer;
  let plugin: PluginBuildVisualizationBlockServer;
  let workflow: WorkflowModel;
  beforeAll(async () => {
    app = await getApp({ plugins: [], skipSupervisor: true });
    await app.pm.add(PluginBuildVisualizationBlockServer, { name: 'plugin-build-visualization-block', enabled: true });
    plugin = app.pm.get('plugin-build-visualization-block');
    await plugin.beforeLoad();
    app.db.collection({
      name: TEST_COLLECTION,
      fields: [
        { type: 'string', name: 'title' },
        { type: 'string', name: 'status' },
      ],
    });
    await app.db.sync();
    await plugin.load();
    await plugin.workflowService.start();
    workflow = (await app.db.getRepository('workflows').findOne({ filter: { key: WORKFLOW_KEY } })) as WorkflowModel;
    plugin.workflowService.workflow.triggers.get('collection').off(workflow);
  });
  afterAll(async () => {
    await plugin?.workflowService.stop();
    await app?.destroy();
  });
  const requireApp = () => app;

  it('creates a queued record and returns immediately (Req 10.1)', async () => {
    const server = requireApp();

    const { ctx, thrown, getBody } = makeCtx({
      values: {
        requirement: 'Show a table of posts',
        collections: [TEST_COLLECTION],
        primaryCollection: TEST_COLLECTION,
        dataSource: 'main',
        llmService: 'openai',
        model: 'gpt-4o-mini',
      },
      currentRoles: ['root'], // bypass ACL
      app: server,
      db: server.db,
      userId: 1,
    });

    // Hold dispatch while verifying the immediate action response.
    const eventQueue = server.eventQueue as unknown as {
      publish: (...args: unknown[]) => Promise<void>;
    };
    const originalPublish = eventQueue.publish;
    eventQueue.publish = async () => {};
    try {
      await build(ctx, noopNext);
    } finally {
      eventQueue.publish = originalPublish;
    }

    // The action returns synchronously with the queued identity (no blocking).
    expect(thrown.status).toBeUndefined();
    const body = getBody();
    expect(body?.id).toBeTruthy();
    expect(body?.buildPhase).toBe('queued');

    // And the persisted record is genuinely in the queued phase.
    const repo = server.db.getRepository(COLLECTION_NAME);
    const persisted = (await repo.findOne({ filterByTk: body?.id })) as unknown as BuildRecordView;
    expect(persisted).toBeTruthy();
    expect(persisted.buildPhase).toBe('queued');
    expect(persisted.status).toBe('building');
  });

  describe('rejects invalid input with 400', () => {
    const base = {
      requirement: 'Valid requirement',
      collections: [TEST_COLLECTION],
      llmService: 'openai',
      model: 'gpt-4o-mini',
    };

    /** Invoke `build` with the given values and assert it throws with `status`. */
    const expectRejected = async (values: Record<string, unknown>, status: number) => {
      // A bare app stub is enough — validation throws before app/db are used.
      const { ctx, thrown } = makeCtx({ values, currentRoles: ['root'], app: {} });
      await expect(build(ctx, noopNext)).rejects.toBeDefined();
      expect(thrown.status).toBe(status);
    };

    it('empty collections → 400', async () => {
      await expectRejected({ ...base, collections: [] }, 400);
    });

    it('empty/whitespace requirement → 400', async () => {
      await expectRejected({ ...base, requirement: '   ' }, 400);
    });

    it('missing llmService → 400', async () => {
      const values = { ...base };
      delete (values as Record<string, unknown>).llmService;
      await expectRejected(values, 400);
    });

    it('missing model → 400', async () => {
      const values = { ...base };
      delete (values as Record<string, unknown>).model;
      await expectRejected(values, 400);
    });
  });

  it('denies a role without list permission with 403 (Req 13.2)', async () => {
    // `assertCollectionPermissions` reads `ctx.app.acl.can(...)`. A non-root
    // role whose `can` returns false must be denied before any record is made.
    const aclStub = { acl: { can: () => false } };
    const { ctx, thrown } = makeCtx({
      values: {
        requirement: 'Valid requirement',
        collections: [TEST_COLLECTION],
        llmService: 'openai',
        model: 'gpt-4o-mini',
      },
      currentRoles: ['member'],
      app: aclStub,
    });

    await expect(build(ctx, noopNext)).rejects.toBeDefined();
    expect(thrown.status).toBe(403);
  });

  it('AI tool invoke creates a queued build record using saved defaults', async () => {
    const server = requireApp();

    const settingsRepo = server.db.getRepository('aiVisualizationBuildSettings');
    const existingSettings = await settingsRepo.findOne();
    if (existingSettings) {
      await existingSettings.update({
        defaultDataSource: 'main',
        defaultCollections: [TEST_COLLECTION],
        defaultLLMService: 'openai',
        defaultModel: 'gpt-4o-mini',
        enableAITool: true,
      });
    } else {
      await settingsRepo.create({
        values: {
          defaultDataSource: 'main',
          defaultCollections: [TEST_COLLECTION],
          defaultLLMService: 'openai',
          defaultModel: 'gpt-4o-mini',
          enableAITool: true,
        },
      });
    }

    const eventQueue = server.eventQueue as unknown as {
      publish: (...args: unknown[]) => Promise<void>;
    };
    const originalPublish = eventQueue.publish;
    eventQueue.publish = async () => {};
    try {
      const result = await buildVisualizationBlockTool.tool.invoke(
        {
          app: server,
          auth: { user: { id: 1 } },
        } as never,
        { requirement: 'Create a table of posts' },
      );

      expect(result.status).toBe('success');
      expect((result.content as { collection?: string }).collection).toBe(COLLECTION_NAME);
      const buildId = String((result.content as { id: number | string }).id);
      const persisted = (await server.db
        .getRepository(COLLECTION_NAME)
        .findOne({ filterByTk: buildId })) as unknown as BuildRecordView;
      expect(persisted).toBeTruthy();
      expect(persisted.status).toBe('building');
      expect(persisted.buildPhase).toBe('queued');
    } finally {
      eventQueue.publish = originalPublish;
    }
  });

  describe('worker pipeline with a stubbed AI provider (Req 5.5 / 5.6 / 12.1)', () => {
    const driveBuild = async (
      server: MockServer,
      invoke: ChatModelStub['invoke'],
      expectedJobs = 3,
    ): Promise<BuildRecordView> => {
      const originalGet = server.pm.get.bind(server.pm);
      const pm = vi.spyOn(server.pm, 'get').mockImplementation((name) => {
        if (name === 'ai')
          return { aiManager: { getLLMService: async () => ({ provider: { chatModel: { invoke } } }) } };
        return originalGet(name);
      });
      const trigger = plugin.workflowService.workflow.triggers.get('collection');
      trigger.on(workflow);
      try {
        const record = await requestBuild(plugin.workflowService, {
          requirement: 'Pipeline run',
          collections: [TEST_COLLECTION],
          primaryCollection: TEST_COLLECTION,
          dataSource: 'main',
          llmService: 'openai',
          model: 'test-model',
        });
        await vi.waitFor(
          async () => {
            await record.reload();
            expect(record.buildPhase).toBe('completed');
            const run = await server.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: record.buildRunId });
            const execution = await server.db.getRepository('executions').findOne({ filterByTk: run.executionId });
            expect(execution.status).toBe(1);
            const jobs = await server.db.getRepository('jobs').find({ filter: { executionId: execution.id } });
            expect(jobs).toHaveLength(expectedJobs);
            expect(jobs.every((job) => job.status === 1)).toBe(true);
          },
          { timeout: 15_000 },
        );
        return record as unknown as BuildRecordView;
      } finally {
        pm.mockRestore();
        trigger.off(workflow);
      }
    };

    it('valid BlockSpec referencing a real field → completed without fallback (Req 12.1)', async () => {
      const server = requireApp();

      const validSpec = {
        version: 1,
        blockType: 'table',
        title: 'Posts',
        primaryCollection: TEST_COLLECTION,
        dataSource: 'main',
        table: { fields: ['title'] },
      };
      const record = await driveBuild(server, async () => ({ content: JSON.stringify(validSpec) }));

      expect(record.status).toBe('completed');
      expect(record.buildPhase).toBe('completed');
      expect(record.usedFallback).toBe(false);
      expect(record.blockSchema).toBeTruthy();
    });

    it('preserves an administrator-added node and carries the analyzed spec across it', async () => {
      const service = plugin.workflowService;
      class Passthrough extends Instruction {
        run() {
          return { status: JOB_STATUS.RESOLVED, result: 'administrative step' };
        }
      }
      service.workflow.registerInstruction('test-administrative-step', new Passthrough(service.workflow));
      await workflow.update({ enabled: false });
      const nodes = await workflow.getNodes();
      const analyzeNode = nodes.find((node) => node.type === 'visualization-analyze');
      const validateNode = nodes.find((node) => node.type === 'visualization-validate');
      const extra = await workflow.createNode({
        type: 'test-administrative-step',
        key: 'test-administrative-step',
        config: {},
        upstreamId: analyzeNode.id,
        downstreamId: validateNode.id,
      });
      await analyzeNode.update({ downstreamId: extra.id });
      await validateNode.update({ upstreamId: extra.id });
      workflow = (await app.db.getRepository('workflows').findOne({ filterByTk: workflow.id })) as WorkflowModel;
      await workflow.update({ enabled: true });
      service.workflow.triggers.get('collection').off(workflow);
      try {
        const record = await driveBuild(
          app,
          async () => ({
            content: JSON.stringify({
              version: 1,
              blockType: 'table',
              title: 'Posts',
              primaryCollection: TEST_COLLECTION,
              dataSource: 'main',
              table: { fields: ['title'] },
            }),
          }),
          4,
        );
        expect(record.status).toBe('completed');
      } finally {
        await workflow.update({ enabled: false });
        await analyzeNode.update({ downstreamId: validateNode.id });
        await validateNode.update({ upstreamId: analyzeNode.id });
        await extra.destroy();
        workflow = (await app.db.getRepository('workflows').findOne({ filterByTk: workflow.id })) as WorkflowModel;
        await workflow.update({ enabled: true });
        service.workflow.triggers.get('collection').off(workflow);
      }
    });

    it('garbage provider output → completed via analyzer fallback (Req 5.5)', async () => {
      const server = requireApp();

      const record = await driveBuild(server, async () => ({
        content: 'I am not JSON at all, just prose from a confused model.',
      }));

      expect(record.status).toBe('completed');
      expect(record.buildPhase).toBe('completed');
      expect(record.usedFallback).toBe(true);
      expect(record.blockSchema).toBeTruthy();
    });

    it('provider invocation throws → completed via fallback (Req 5.6)', async () => {
      const server = requireApp();

      const record = await driveBuild(server, async () => {
        throw new Error('LLM transport failure');
      });

      // Graceful degradation: a transport failure never leaves the build broken
      // — it completes using the grounded fallback spec. The analyzer records
      // the underlying error mid-run; the build log preserves the fallback
      // evidence after the run completes (the completion write clears the
      // transient errorMessage).
      expect(record.status).toBe('completed');
      expect(record.buildPhase).toBe('completed');
      expect(record.usedFallback).toBe(true);
      expect(record.blockSchema).toBeTruthy();
      expect(String(record.buildLog ?? '')).toMatch(/fallback/i);
    });
  });
});
