/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Form } from 'antd';
import { describe, it, expect, vi } from 'vitest';
import type { ToolsUIProperties } from '@nocobase/client-v2';
import type { FlowEngine, FlowEngineContext } from '@nocobase/flow-engine';
import {
  detectActiveTab,
  formatBlockOptionLabel,
  planCard,
  RecordActionInstruction,
  refreshModel,
  SurfacePicker,
  tabOptions,
} from '../builder';
import type { API } from '../builder';

const { translate, mockSetSessionContextItems } = vi.hoisted(() => ({
  translate: (key: string) => key,
  mockSetSessionContextItems: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({ Instruction: class {}, useNodeContext: () => undefined }));
vi.mock('@nocobase/plugin-ai/client-v2', () => ({
  getGlobalChatBoxRuntime: () => ({
    chatConversationModel: { currentConversation: 'session-1' },
    chatMessageModel: { setSessionContextItems: mockSetSessionContextItems },
  }),
}));

describe('Atlas builder in chat', () => {
  it('offers visible tabs in both nested and flat native route lists and detects the active page tab', () => {
    const tab = { id: '2', type: 'tabs', schemaUid: 'tab', title: 'Orders', parentId: '1' };
    const page = { id: '1', type: 'flowPage', schemaUid: 'page', title: 'Sales', enableTabs: true };
    const expected = [{ value: 'tab', pageUid: 'page', label: 'Sales / Orders' }];
    const opts = tabOptions([page, tab]);
    expect(opts).toEqual(expected);
    expect(tabOptions([{ ...page, children: [tab] }])).toEqual(expected);
    expect(tabOptions([{ ...page, enableTabs: false, children: [{ ...tab, hidden: true }] }])[0].value).toBe('tab');
    expect(detectActiveTab(opts, [page, tab], '/admin/page')).toBe('tab');
    expect(detectActiveTab(opts, [page, tab], '/admin/1')).toBe('tab');
  });

  it('loads blocks inside the selected page/tab and attaches either a specific block or the whole tab while clearing stale Pick block tags', async () => {
    const requests = vi.fn(async () => ({
      data: {
        data: {
          pageUid: 'page-1',
          tabUid: 'tab-1',
          blocks: [
            { uid: 'tbl-1', type: 'TableBlockModel', title: 'Review history', collection: 'taskReviews' },
            { uid: 'frm-1', type: 'FilterFormBlockModel', title: '', collection: 'taskReviews' },
          ],
        },
      },
    }));
    expect(
      formatBlockOptionLabel(
        { uid: 'tbl-1', type: 'TableBlockModel', title: 'Review history', collection: 'taskReviews' },
        0,
      ),
    ).toBe('[Table] Review history (taskReviews)');

    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const close = vi.fn();
    render(
      <SurfacePicker
        api={{ request: requests } as unknown as API}
        ctx={{} as unknown as FlowEngineContext}
        options={[{ value: 'tab-1', pageUid: 'page-1', label: 'Team Tasks' }]}
        initialTab="tab-1"
        contextItems={[{ type: 'flow-model', uid: 'old-picked-block' }]}
        onAdd={onAdd}
        onRemove={onRemove}
        close={close}
      />,
    );

    await waitFor(() =>
      expect(requests).toHaveBeenCalledWith({
        url: 'appBuilderAdvance:blocks',
        method: 'post',
        data: { tabUid: 'tab-1' },
      }),
    );

    const blockSelect = screen.getByLabelText('Block in page');
    fireEvent.mouseDown(blockSelect);
    const blockOption = await screen.findByText('[Table] Review history (taskReviews)');
    fireEvent.click(blockOption);

    const attachBtn = await screen.findByRole('button', { name: 'Attach block' });
    fireEvent.click(attachBtn);

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(onRemove).toHaveBeenCalledWith('old-picked-block');
    expect(mockSetSessionContextItems).toHaveBeenCalled();
    expect(onAdd.mock.calls[0][0]).toMatchObject({
      uid: 'tbl-1',
      title: 'Team Tasks · [Table] Review history (taskReviews)',
      content: {
        pageUid: 'page-1',
        tabUid: 'tab-1',
        blockUid: 'tbl-1',
        blockType: 'TableBlockModel',
        collection: 'taskReviews',
      },
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('supports 1-click Attach current page on an empty page/tab and falls back to tabUid during live refresh', async () => {
    const requests = vi.fn(async () => ({
      data: { data: { pageUid: 'page-empty', tabUid: 'tab-empty', blocks: [] } },
    }));
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const close = vi.fn();
    render(
      <SurfacePicker
        api={{ request: requests } as unknown as API}
        ctx={{} as unknown as FlowEngineContext}
        options={[{ value: 'tab-empty', pageUid: 'page-empty', label: 'Empty Workspace' }]}
        initialTab="tab-empty"
        contextItems={[{ type: 'flow-model', uid: 'stale-block' }]}
        onAdd={onAdd}
        onRemove={onRemove}
        close={close}
      />,
    );

    await screen.findByText('No blocks in this page yet. Attach the page/tab to add new blocks.');
    const quickAttach = screen.getByRole('button', { name: 'Attach current page' });
    fireEvent.click(quickAttach);

    expect(onRemove).toHaveBeenCalledWith('stale-block');
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0]).toMatchObject({
      uid: 'tab-empty',
      title: 'Empty Workspace',
      content: { pageUid: 'page-empty', tabUid: 'tab-empty', surfaceKind: 'tab' },
    });
    expect(close).toHaveBeenCalledTimes(1);

    const tabRefresh = vi.fn();
    const engine = {
      getModel: vi.fn((id: string) => (id === 'tab-empty' ? { refresh: tabRefresh } : undefined)),
    } as unknown as FlowEngine;
    await refreshModel(engine, 'unmounted-grid', 'tab-empty');
    expect(tabRefresh).toHaveBeenCalledTimes(1);

    // Syncing newly composed blocks into an empty page's mounted ephemeral BlockGridModel in place
    const createdChildren: unknown[] = [];
    const liveGrid = {
      uid: 'ephemeral-local-grid',
      use: 'BlockGridModel',
      subKey: 'grid',
      subModels: { items: [] as unknown[] },
      addSubModel: vi.fn((_k: string, child: unknown) => liveGrid.subModels.items.push(child)),
      setProps: vi.fn(),
      setStepParams: vi.fn(),
      invalidateFlowCache: vi.fn(),
      refresh: vi.fn(),
      flowEngine: {
        modelRepository: {
          findOne: vi.fn(async () => ({
            uid: 'persisted-server-grid',
            props: { rows: { row1: [['tbl-new']] }, rowOrder: ['row1'], sizes: { row1: [24] } },
            stepParams: { gridSettings: { grid: { rowOrder: ['row1'] } } },
            subModels: { items: [{ uid: 'tbl-new', use: 'TableBlockModel' }] },
          })),
        },
        createModelAsync: vi.fn(async (spec: Record<string, unknown>) => {
          createdChildren.push(spec);
          return { uid: spec.uid };
        }),
      },
    };
    const tabWithEphemeralGrid = {
      uid: 'tab-empty',
      subModels: { grid: liveGrid },
      refresh: vi.fn(),
    };
    const gridEngine = {
      getModel: vi.fn((id: string) => (id === 'tab-empty' ? tabWithEphemeralGrid : undefined)),
    } as unknown as FlowEngine;
    await refreshModel(gridEngine, 'persisted-server-grid', 'tab-empty');
    expect(liveGrid.addSubModel).toHaveBeenCalledTimes(1);
    expect(createdChildren[0]).toMatchObject({ uid: 'tbl-new', parentId: 'ephemeral-local-grid' });
    expect(liveGrid.setProps).toHaveBeenCalledWith({
      rows: { row1: [['tbl-new']] },
      rowOrder: ['row1'],
      sizes: { row1: [24] },
    });
    expect(liveGrid.refresh).toHaveBeenCalledTimes(1);
    expect(tabWithEphemeralGrid.refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes all affected live UI models automatically when auto-applied or approved on human click', async () => {
    const requests = vi.fn(async ({ url }) => ({
      data: {
        data: url.endsWith(':confirm')
          ? { state: 'done', results: [{ refreshUid: 'table-a' }, { refreshUid: 'table-b' }] }
          : { state: 'pending', preview: { field: 'status' } },
      },
    }));
    const refresh = vi.fn();
    const engine = { getModel: vi.fn(() => ({ refresh })) } as unknown as FlowEngine;
    const Card = planCard({ request: requests } as unknown as API, engine);
    const validId = 'a'.repeat(48);
    const streamingProps = {
      toolCall: { id: 'call', name: 'app_builder_submit', args: { planId: 'a'.repeat(12) }, invokeStatus: 'running' },
    } as ToolsUIProperties;
    const { rerender } = render(<Card {...streamingProps} />);
    expect(requests).not.toHaveBeenCalled();

    const props = {
      toolCall: { id: 'call', name: 'app_builder_submit', args: { planId: validId }, invokeStatus: 'done' },
    } as ToolsUIProperties;
    rerender(<Card {...props} />);
    const apply = await screen.findByRole('button', { name: 'Apply changes' });
    expect(requests.mock.calls.map(([r]) => r.url)).toEqual(['appBuilderAdvance:view']);
    fireEvent.click(apply);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(screen.getByText('done')).toBeTruthy();
  });

  it('replaces only the changed model in its original sibling slot', async () => {
    const sibling = { uid: 'other' },
      child = { uid: 'target' },
      fresh = { uid: 'target', refresh: vi.fn() };
    const parent = {
      subModels: { items: [child, sibling] },
      refresh: vi.fn(),
      addSubModel: vi.fn((_key, model) => parent.subModels.items.push(model)),
    };
    const model = {
      ...child,
      parent,
      subKey: 'items',
      flowEngine: {
        loadModel: vi.fn(async () => {
          parent.subModels.items.splice(0, 1);
          return fresh;
        }),
      },
    };
    await refreshModel({ getModel: () => model } as unknown as FlowEngine, 'target');
    expect(parent.subModels.items).toEqual([fresh, sibling]);
    expect(parent.subModels.items[0]).toBe(fresh);
    expect(fresh.refresh).toHaveBeenCalledTimes(1);
    expect(parent.refresh).toHaveBeenCalledTimes(1);
  });

  it('hides the internal record instruction from manual insertion and renders its read-only config', async () => {
    const instruction = new RecordActionInstruction();
    expect(instruction.isAvailable()).toBe(false);
    const { default: Fieldset } = await instruction.FieldsetLoader();
    render(
      <Form initialValues={{ config: { collection: 'orders', action: 'update' } }}>
        <Fieldset />
      </Form>,
    );
    expect(screen.getByText(/"collection": "orders"/)).toBeTruthy();
  });
});
