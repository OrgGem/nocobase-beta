// SPDX-License-Identifier: Apache-2.0

import { createMockServer } from '@nocobase/test';
import type { MockServer } from '@nocobase/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginBuildUITemplateServer from '../plugin';
import {
  BUILD_TEMPLATE_STALE_HEARTBEAT_MS,
  recoverInterruptedBuilds,
  runBuildQueueTick,
  unregisterBuildTemplateQueue,
} from '../actions/build';
import type { FlowModelNode } from '../flow-model-builder';

describe('plugin-build-ui-template server', () => {
  let app: MockServer;
  let rootAgent: ReturnType<MockServer['agent']>;
  let invokeMock: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    app = await createMockServer({
      acl: true,
      plugins: [
        'acl',
        'field-sort',
        'users',
        'auth',
        'data-source-manager',
        'flow-engine',
        'ui-templates',
        'error-handler',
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

    invokeMock = vi.fn();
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

    await new PluginBuildUITemplateServer(app, { name: 'plugin-build-ui-template' }).load();
    unregisterBuildTemplateQueue(app);
    rootAgent = await app.agent().login(1);
  }, 120000);

  beforeEach(async () => {
    invokeMock.mockReset();
    await app.db.getRepository('aiBuildUiTemplateSpaces').destroy({ truncate: true });
    await app.db.getRepository('flowModelTemplateUsages').destroy({ truncate: true });
    await app.db.getRepository('flowModelTemplates').destroy({ truncate: true });
  });

  afterAll(async () => {
    unregisterBuildTemplateQueue(app);
    await app?.destroy();
  });

  it('builds a valid NocoBase v2 CreateFormModel block template with dataSourceKey and grid layout', async () => {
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

    const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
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

    await runBuildQueueTick(app);

    const updatedSpace = await spaceRepo.findById(spaceId);
    expect(updatedSpace?.get('status')).toBe('completed');
    const templateUid = String(updatedSpace?.get('templateUid'));
    expect(templateUid).toBeTruthy();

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
    expect(savedTree).toBeTruthy();
    expect(savedTree?.use).toBe('CreateFormModel');
    expect(savedTree?.stepParams).toMatchObject({
      resourceSettings: {
        init: {
          dataSourceKey: 'main',
          collectionName: 'orders',
        },
      },
    });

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

    const gridLayout = (grid?.stepParams as { gridSettings?: { grid?: { rowOrder?: string[] } } })?.gridSettings?.grid;
    expect(gridLayout?.rowOrder?.length).toBe(3);
  });

  it('builds a valid ChildPageModel popup template with record filterByTk for DetailsBlockModel', async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        blockType: 'DetailsBlockModel',
        title: 'Order Details',
        tabTitle: 'Overview',
        fields: ['orderNo', 'amount', 'notes'],
      }),
    });

    const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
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

    await runBuildQueueTick(app);

    const updatedSpace = await spaceRepo.findById(spaceId);
    expect(updatedSpace?.get('status')).toBe('completed');
    const templateUid = String(updatedSpace?.get('templateUid'));

    const tpl = await app.db.getRepository('flowModelTemplates').findOne({ filter: { uid: templateUid } });
    expect(tpl?.get('type')).toBe('popup');
    expect(tpl?.get('useModel')).toBe('ViewActionModel');
    expect(tpl?.get('dataSourceKey')).toBe('main');
    expect(tpl?.get('collectionName')).toBe('orders');
    expect(tpl?.get('filterByTk')).toBe('{{ ctx.record.id }}');

    const flowRepo = app.db.getRepository('flowModels') as unknown as {
      findModelById(uid: string): Promise<FlowModelNode | null>;
    };
    const popupRoot = await flowRepo.findModelById(String(tpl?.get('targetUid')));
    expect(popupRoot?.use).toBe('ChildPageModel');
    const tabs = popupRoot?.subModels?.tabs as FlowModelNode[];
    expect(tabs?.[0]?.use).toBe('ChildPageTabModel');
    const blockGrid = tabs?.[0]?.subModels?.grid as FlowModelNode;
    expect(blockGrid?.use).toBe('BlockGridModel');
    const detailsBlock = (blockGrid?.subModels?.items as FlowModelNode[])?.[0];
    expect(detailsBlock?.use).toBe('DetailsBlockModel');
    expect(detailsBlock?.stepParams).toMatchObject({
      resourceSettings: {
        init: {
          dataSourceKey: 'main',
          collectionName: 'orders',
          filterByTk: '{{ctx.view.inputArgs.filterByTk}}',
        },
      },
    });
    expect((detailsBlock?.subModels?.grid as FlowModelNode)?.use).toBe('DetailsGridModel');
  });

  it('rejects internal Build Guide / system collections and enforces targetCollection ACL', async () => {
    await app.db.getRepository('roles').create({
      values: { name: 'tpl-author', title: 'Template Author', snippets: ['pm.ai-build-ui-template'] },
    });
    const user = await app.db.getRepository('users').create({
      values: { username: 'tpl-author-user', roles: ['tpl-author'] },
    });
    const authorAgent = await app.agent().login(user);

    // 1. Reject binding to internal Build Guide collections (prevents 403 ResponseError on ReferenceBlockModel)
    const guideRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Bad Guide Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        targetCollection: 'aiBuildGuideRuns',
        promptRequirements: 'List runs',
      },
    });
    expect(guideRes.status).toBe(400);

    // 2. Reject binding to business collection when role lacks read permission on `orders`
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

    // 3. Reject direct client tampering with internal build state fields
    const tamperRes = await authorAgent.resource('aiBuildUiTemplateSpaces').create({
      values: {
        title: 'Tampered Space',
        llmService: 'openai',
        model: 'gpt-4o',
        type: 'block',
        promptRequirements: 'Standalone block',
        status: 'completed',
      },
    });
    expect(tamperRes.status).toBe(403);

    // 4. Allow once role is granted `orders:list`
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

  it('recovers stale generating builds while leaving live heartbeating HA builds untouched', async () => {
    const spaceRepo = app.db.getRepository('aiBuildUiTemplateSpaces');
    const freshSpace = await spaceRepo.create({
      values: {
        title: 'Live Worker Build',
        llmService: 'openai',
        model: 'gpt-4o',
        status: 'building',
        buildPhase: 'generating',
        buildRunId: 'live-run',
        buildStartedAt: new Date(),
        buildHeartbeatAt: new Date(),
      },
    });
    const staleSpace = await spaceRepo.create({
      values: {
        title: 'Crashed Worker Build',
        llmService: 'openai',
        model: 'gpt-4o',
        status: 'building',
        buildPhase: 'generating',
        buildRunId: 'stale-run',
        buildStartedAt: new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS * 2),
        buildHeartbeatAt: new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS * 2),
      },
    });

    await recoverInterruptedBuilds(app);

    const reloadedFresh = await spaceRepo.findById(freshSpace.get('id'));
    const reloadedStale = await spaceRepo.findById(staleSpace.get('id'));
    expect(reloadedFresh?.get('buildPhase')).toBe('generating');
    expect(reloadedStale?.get('buildPhase')).toBe('queued');

    // Reject concurrent build & delete while status === 'building'
    const dupBuild = await rootAgent.resource('aiBuildUiTemplateSpaces').build({ filterByTk: freshSpace.get('id') });
    expect(dupBuild.status).toBe(409);

    const delBuilding = await rootAgent
      .resource('aiBuildUiTemplateSpaces')
      .destroy({ filterByTk: freshSpace.get('id') });
    expect(delBuilding.status).toBe(409);
  });
});
