// SPDX-License-Identifier: Apache-2.0

import { EXECUTION_STATUS, JOB_STATUS, type WorkflowModel } from '@nocobase/plugin-workflow';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILD_UI_TEMPLATE_INSTRUCTION_KEY,
  BUILD_UI_TEMPLATE_RUNS_COLLECTION,
  BUILD_UI_TEMPLATE_SPACES_COLLECTION,
  BUILD_UI_TEMPLATE_WORKFLOW_KEY,
} from '../../shared/constants';
import { BUILD_TEMPLATE_STALE_HEARTBEAT_MS } from '../actions/build';
import type { FlowModelNode } from '../flow-model-builder';
import PluginBuildUITemplateServer from '../plugin';

describe('plugin-build-ui-template NocoBase Workflow & HTTP integration', () => {
  let app: MockServer;
  let pluginInstance: PluginBuildUITemplateServer;
  let rootAgent: ReturnType<MockServer['agent']>;
  let invokeMock: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    invokeMock = vi.fn();

    app = await createMockServer({
      acl: true,
      skipSupervisor: true,
      plugins: [
        'acl',
        'field-sort',
        'users',
        'auth',
        'data-source-manager',
        'flow-engine',
        'ui-templates',
        'workflow',
        'error-handler',
        [PluginBuildUITemplateServer, { name: 'plugin-build-ui-template', packageName: 'plugin-build-ui-template' }],
      ],
    });

    app.db.collection({
      name: 'customers',
      fields: [
        { type: 'bigInt', name: 'id', autoIncrement: true, primaryKey: true },
        { type: 'string', name: 'name', interface: 'input', uiSchema: { title: 'Customer Name' } },
      ],
    });

    app.db.collection({
      name: 'orders',
      fields: [
        { type: 'bigInt', name: 'id', autoIncrement: true, primaryKey: true },
        { type: 'string', name: 'orderNo', interface: 'input', uiSchema: { title: 'Order No' } },
        { type: 'float', name: 'amount', interface: 'number', uiSchema: { title: 'Amount' } },
        { type: 'text', name: 'notes', interface: 'textarea', uiSchema: { title: 'Notes' } },
        {
          type: 'belongsTo',
          name: 'customer',
          target: 'customers',
          foreignKey: 'customerId',
          interface: 'm2o',
          uiSchema: { title: 'Customer' },
        },
      ],
    });

    await app.db.sync();

    const originalPmGet = app.pm.get.bind(app.pm);
    vi.spyOn(app.pm, 'get').mockImplementation((name: unknown) => {
      if (name === 'ai' || name === '@nocobase/plugin-ai') {
        return {
          aiManager: {
            getLLMService: async () => ({
              provider: {
                chatModel: {
                  invoke: invokeMock,
                },
              },
            }),
          },
        } as unknown as ReturnType<typeof app.pm.get>;
      }
      return originalPmGet(name as Parameters<typeof app.pm.get>[0]);
    });

    pluginInstance = app.pm.get('plugin-build-ui-template') as PluginBuildUITemplateServer;
    await pluginInstance.workflowService.provisionWorkflow();
    rootAgent = await app.agent().login(1);
  }, 120000);

  beforeEach(async () => {
    invokeMock.mockReset();
    await app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION).destroy({ truncate: true });
    await app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION).destroy({ truncate: true });
    await app.db.getRepository('flowModelTemplateUsages').destroy({ truncate: true });
    await app.db.getRepository('flowModelTemplates').destroy({ truncate: true });
  });

  afterAll(async () => {
    await pluginInstance?.workflowService?.stopLifecycle();
    await app?.destroy();
  });

  async function waitForSpaceTerminal(spaceId: string) {
    const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (attempt > 0 && attempt % 5 === 0) {
        await pluginInstance.workflowService.reconcile({ dispatchGraceMs: 0 });
      }
      const space = await spaceRepo.findById(spaceId);
      const status = space?.get('status');
      if (status === 'completed' || status === 'error') {
        return space;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const latest = await spaceRepo.findById(spaceId);
    throw new Error(`Space ${spaceId} did not finish in time: ${JSON.stringify(latest?.toJSON?.())}`);
  }

  async function waitForExecutionSettled(executionId: number) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const execution = await app.db.getRepository('executions').findOne({ filterByTk: executionId });
      if (execution && execution.status !== EXECUTION_STATUS.STARTED && execution.status !== null) {
        return execution;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return app.db.getRepository('executions').findOne({ filterByTk: executionId });
  }

  it('auto-provisions managed collection workflow idempotently without overwriting admin customizations', async () => {
    const flow = (await app.db.getRepository('workflows').findOne({
      filter: { key: BUILD_UI_TEMPLATE_WORKFLOW_KEY, current: true },
    })) as WorkflowModel | null;

    expect(flow).toBeTruthy();
    expect(flow?.type).toBe('collection');
    expect(flow?.sync).toBe(false);
    expect(flow?.enabled).toBe(true);
    expect(flow?.config).toMatchObject({
      collection: BUILD_UI_TEMPLATE_RUNS_COLLECTION,
      mode: 1,
    });

    const nodes = await app.db.getRepository('flow_nodes').find({
      filter: { workflowId: flow?.id, type: BUILD_UI_TEMPLATE_INSTRUCTION_KEY },
    });
    expect(nodes).toHaveLength(1);

    await flow?.update({ title: 'Admin Customized UI Template Flow' });
    const reprovisioned = await pluginInstance.workflowService.provisionWorkflow();
    expect(reprovisioned?.id).toBe(flow?.id);
    expect(reprovisioned?.title).toBe('Admin Customized UI Template Flow');
  });

  it('builds a NocoBase v2 CreateFormModel block template through NocoBase Workflow queue', async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        blockType: 'CreateFormModel',
        title: 'Create Order',
        columns: 2,
        rows: [['orderNo', 'amount'], ['customer'], ['notes']],
        fields: [
          { field: 'orderNo', required: true, placeholder: 'ORD-001' },
          { field: 'amount', required: true },
          { field: 'customer' },
          { field: 'notes' },
          { field: 'nonExistentHallucinatedField' },
        ],
      }),
    });

    const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    const created = await spaceRepo.create({
      values: {
        title: 'Order Entry Form',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'orders',
        promptRequirements: 'Create an order form with 2 columns',
      },
    });
    const spaceId = String(created.get('id'));

    const res = await rootAgent.resource('aiBuildUiTemplateSpaces').build({ filterByTk: spaceId });
    expect(res.status).toBe(200);
    expect(res.body.data?.mode ?? res.body.mode).toBe('workflow');
    const runId = String(res.body.data?.runId ?? res.body.runId);
    expect(runId).toBeTruthy();

    const updatedSpace = await waitForSpaceTerminal(spaceId);
    expect(updatedSpace?.get('status')).toBe('completed');
    const executionId = Number(updatedSpace?.get('executionId'));
    expect(executionId).toBeGreaterThan(0);

    const execRow = await waitForExecutionSettled(executionId);
    expect(execRow?.status).toBe(EXECUTION_STATUS.RESOLVED);

    const jobRow = await app.db.getRepository('jobs').findOne({ filter: { executionId } });
    expect(jobRow?.status).toBe(JOB_STATUS.RESOLVED);
    expect(jobRow?.get('result')).toMatchObject({
      spaceId,
      runId,
      useModel: 'CreateFormModel',
      collectionName: 'orders',
      _input: expect.objectContaining({
        spaceId,
        runId,
        llmService: 'openai',
        model: 'gpt-4o',
      }),
      _outputSummary: expect.objectContaining({
        useModel: 'CreateFormModel',
        collectionName: 'orders',
      }),
    });
    expect(String(jobRow?.get('log') || '')).toContain('[COMPLETED]');

    const runRow = await app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION).findById(runId);
    expect(runRow?.get('state')).toBe('completed');

    const templateUid = String(updatedSpace?.get('templateUid'));
    expect(templateUid).toBeTruthy();
    expect(runRow?.get('templateUid')).toBe(templateUid);

    const tpl = await app.db.getRepository('flowModelTemplates').findOne({ filter: { uid: templateUid } });
    expect(tpl).toBeTruthy();
    expect(tpl?.get('dataSourceKey')).toBe('main');
    expect(tpl?.get('collectionName')).toBe('orders');
    expect(tpl?.get('type')).toBe('block');
    expect(tpl?.get('useModel')).toBe('CreateFormModel');

    const targetUid = String(tpl?.get('targetUid'));
    const flowRepo = app.db.getRepository('flowModels') as unknown as {
      findModelById(uid: string): Promise<FlowModelNode | null>;
    };
    const savedTree = await flowRepo.findModelById(targetUid);
    expect(savedTree?.use).toBe('CreateFormModel');

    const grid = savedTree?.subModels?.grid as FlowModelNode | undefined;
    expect(grid?.use).toBe('FormGridModel');
    const items = (grid?.subModels?.items || []) as FlowModelNode[];
    expect(items).toHaveLength(4);

    const fieldUsesByPath = new Map(
      items.map((item) => {
        const init = (item.stepParams as { fieldSettings?: { init?: { fieldPath?: string } } })?.fieldSettings?.init;
        const inner = item.subModels?.field as FlowModelNode | undefined;
        return [init?.fieldPath, { wrapperUse: item.use, innerUse: inner?.use }];
      }),
    );

    expect(fieldUsesByPath.get('orderNo')).toEqual({ wrapperUse: 'FormItemModel', innerUse: 'InputFieldModel' });
    expect(fieldUsesByPath.get('amount')).toEqual({ wrapperUse: 'FormItemModel', innerUse: 'NumberFieldModel' });
    expect(fieldUsesByPath.get('customer')).toEqual({
      wrapperUse: 'FormItemModel',
      innerUse: 'RecordSelectFieldModel',
    });
    expect(fieldUsesByPath.get('notes')).toEqual({ wrapperUse: 'FormItemModel', innerUse: 'TextareaFieldModel' });
  });

  it('builds a ChildPageModel popup template via Workflow and cascades run + unused template cleanup on destroy', async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        blockType: 'DetailsBlockModel',
        title: 'Order Details',
        tabTitle: 'Overview',
        fields: ['orderNo', 'amount', 'notes'],
      }),
    });

    const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    const created = await spaceRepo.create({
      values: {
        title: 'Order Detail Popup',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'popup',
        targetCollection: 'orders',
        promptRequirements: 'Popup showing order details',
      },
    });
    const spaceId = String(created.get('id'));

    const res = await rootAgent.resource('aiBuildUiTemplateSpaces').build({ filterByTk: spaceId });
    expect(res.status).toBe(200);

    const updatedSpace = await waitForSpaceTerminal(spaceId);
    expect(updatedSpace?.get('status')).toBe('completed');
    const executionId = Number(updatedSpace?.get('executionId'));
    await waitForExecutionSettled(executionId);

    const templateUid = String(updatedSpace?.get('templateUid'));
    const tpl = await app.db.getRepository('flowModelTemplates').findOne({ filter: { uid: templateUid } });
    expect(tpl?.get('type')).toBe('popup');
    expect(tpl?.get('useModel')).toBe('ViewActionModel');
    expect(tpl?.get('filterByTk')).toBe('{{ ctx.record.id }}');

    const flowRepo = app.db.getRepository('flowModels') as unknown as {
      findModelById(uid: string): Promise<FlowModelNode | null>;
    };
    const popupRoot = await flowRepo.findModelById(String(tpl?.get('targetUid')));
    expect(popupRoot?.use).toBe('ChildPageModel');
    const tabs = popupRoot?.subModels?.tabs as FlowModelNode[];
    const blockGrid = tabs?.[0]?.subModels?.grid as FlowModelNode;
    const detailsBlock = (blockGrid?.subModels?.items as FlowModelNode[])?.[0];
    expect(detailsBlock?.use).toBe('DetailsBlockModel');

    const delRes = await rootAgent.resource('aiBuildUiTemplateSpaces').destroy({ filterByTk: spaceId });
    expect(delRes.status).toBe(200);

    const remainingRuns = await app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION).count({
      filter: { spaceId },
    });
    expect(remainingRuns).toBe(0);

    const cleanedTemplate = await app.db.getRepository('flowModelTemplates').findOne({ filter: { uid: templateUid } });
    expect(cleanedTemplate).toBeNull();
  });

  it('rejects internal collections, enforces targetCollection ACL, and guards workflow tracking fields', async () => {
    await app.db.getRepository('roles').create({
      values: { name: 'tpl-author', title: 'Template Author', snippets: ['pm.ai-build-ui-template'] },
    });
    const user = await app.db.getRepository('users').create({
      values: { username: 'tpl-author-user', roles: ['tpl-author'] },
    });
    const authorAgent = await app.agent().login(user);

    const ownRunsRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Bad Internal Runs Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: BUILD_UI_TEMPLATE_RUNS_COLLECTION,
        promptRequirements: 'List runs',
      },
    });
    expect(ownRunsRes.status).toBe(400);

    const deniedCreateRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Unauthorized Orders Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'orders',
        promptRequirements: 'List orders',
      },
    });
    expect(deniedCreateRes.status).toBe(403);

    const tamperWorkflowRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Tampered Workflow Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        promptRequirements: 'Standalone block',
        executionId: 999,
      },
    });
    expect(tamperWorkflowRes.status).toBe(403);

    app.acl.getRole('tpl-author')?.grantAction('orders:list', {});
    const allowedCreateRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Authorized Orders Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'orders',
        promptRequirements: 'List orders',
      },
    });
    expect(allowedCreateRes.status).toBe(200);
  });

  it('reconciles crashed worker runs via workflow re-enqueue while leaving live heartbeating HA builds untouched', async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        blockType: 'TableBlockModel',
        title: 'Orders Table',
        fields: ['orderNo', 'amount'],
      }),
    });

    const flow = await pluginInstance.workflowService.provisionWorkflow();
    expect(flow).toBeTruthy();

    const spaceRepo = app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    const runsModel = app.db.getCollection(BUILD_UI_TEMPLATE_RUNS_COLLECTION).model;

    const freshSpace = await spaceRepo.create({
      values: {
        title: 'Live Worker Build',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'orders',
        status: 'building',
        buildPhase: 'generating',
        buildRunId: 'live-run-id',
        workflowId: flow?.id,
        buildStartedAt: new Date(),
        buildHeartbeatAt: new Date(),
      },
    });
    await runsModel.create({
      id: 'live-run-id',
      spaceId: String(freshSpace.get('id')),
      workflowId: flow?.id,
      workflowKey: BUILD_UI_TEMPLATE_WORKFLOW_KEY,
      state: 'running',
    });

    const staleTime = new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS * 2);
    const staleSpace = await spaceRepo.create({
      values: {
        title: 'Crashed Worker Build',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'orders',
        promptRequirements: 'Show orders table',
        status: 'building',
        buildPhase: 'generating',
        buildRunId: 'stale-run-id',
        workflowId: flow?.id,
        buildStartedAt: staleTime,
        buildHeartbeatAt: staleTime,
      },
    });
    await runsModel.create({
      id: 'stale-run-id',
      spaceId: String(staleSpace.get('id')),
      workflowId: flow?.id,
      workflowKey: BUILD_UI_TEMPLATE_WORKFLOW_KEY,
      state: 'running',
    });

    // Reject concurrent build & delete while status === 'building'
    const dupBuild = await rootAgent.resource('aiBuildUiTemplateSpaces').build({ filterByTk: freshSpace.get('id') });
    expect(dupBuild.status).toBe(409);

    const delBuilding = await rootAgent
      .resource('aiBuildUiTemplateSpaces')
      .destroy({ filterByTk: freshSpace.get('id') });
    expect(delBuilding.status).toBe(409);

    await pluginInstance.workflowService.reconcile({ dispatchGraceMs: 0 });

    const reloadedFresh = await spaceRepo.findById(freshSpace.get('id'));
    expect(reloadedFresh?.get('status')).toBe('building');
    expect(reloadedFresh?.get('buildPhase')).toBe('generating');
    expect(reloadedFresh?.get('buildRunId')).toBe('live-run-id');

    const oldStaleRun = await app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION).findById('stale-run-id');
    expect(oldStaleRun?.get('state')).toBe('failed');

    const recoveredSpace = await waitForSpaceTerminal(String(staleSpace.get('id')));
    expect(recoveredSpace?.get('status')).toBe('completed');
    expect(recoveredSpace?.get('buildRunId')).not.toBe('stale-run-id');
    expect(recoveredSpace?.get('templateUid')).toBeTruthy();
  });
});
