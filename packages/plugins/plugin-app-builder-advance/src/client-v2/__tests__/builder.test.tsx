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
import type { FlowEngine } from '@nocobase/flow-engine';
import { planCard, RecordActionInstruction, refreshModel, tabOptions } from '../builder';
import type { API } from '../builder';
const { translate } = vi.hoisted(() => ({ translate: (key: string) => key }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({ Instruction: class {}, useNodeContext: () => undefined }));
describe('Atlas builder in chat', () => {
  it('offers visible tabs in both nested and flat native route lists', () => {
    const tab = { id: '2', type: 'tabs', schemaUid: 'tab', title: 'Orders', parentId: '1' };
    const page = { id: '1', type: 'flowPage', schemaUid: 'page', title: 'Sales', enableTabs: true };
    const expected = [{ value: 'tab', pageUid: 'page', label: 'Sales / Orders' }];
    expect(tabOptions([page, tab])).toEqual(expected);
    expect(tabOptions([{ ...page, children: [tab] }])).toEqual(expected);
    expect(tabOptions([{ ...page, enableTabs: false, children: [{ ...tab, hidden: true }] }])[0].value).toBe('tab');
  });
  it('approves on the human click and reloads the selected surface', async () => {
    const requests = vi.fn(async ({ url }) => ({
      data: {
        data: url.endsWith(':confirm')
          ? { state: 'done', results: [{ refreshUid: 'table' }] }
          : { state: 'pending', preview: { field: 'status' } },
      },
    }));
    const refresh = vi.fn();
    const engine = { getModel: vi.fn(() => ({ refresh })) } as unknown as FlowEngine;
    const Card = planCard({ request: requests } as unknown as API, engine);
    const props = {
      toolCall: { id: 'call', name: 'app_builder_submit', args: { planId: 'one' }, invokeStatus: 'done' },
    } as ToolsUIProperties;
    render(<Card {...props} />);
    const apply = await screen.findByRole('button', { name: 'Apply changes' });
    expect(requests.mock.calls.map(([r]) => r.url)).toEqual(['appBuilderAdvance:view']);
    fireEvent.click(apply);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByText('done')).toBeTruthy();
  });
  it('replaces only the changed model in its original sibling slot', async () => {
    const sibling = { uid: 'other' },
      child = { uid: 'target' },
      fresh = { uid: 'target' };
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
