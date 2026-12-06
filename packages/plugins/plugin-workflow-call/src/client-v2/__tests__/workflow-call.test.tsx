/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Button, Form } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_WORKFLOW } from '../../common';
import LegacyPlugin from '../../client';
import ModernPlugin from '..';
import { CallInstruction } from '../CallInstruction';
import CallFields, { CallPreset } from '../CallFields';

const { api, list } = vi.hoisted(() => {
  const list = vi.fn();
  return { api: { resource: () => ({ list }) }, list };
});
vi.mock('@nocobase/flow-engine', () => ({ useFlowEngineContext: () => ({ api }) }));
vi.mock('@nocobase/client', () => ({ Plugin: class {} }));
vi.mock('@nocobase/client-v2', () => ({ Plugin: class {} }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class {},
  WorkflowTypedVariableInput: ({ value, onChange }: { value?: unknown; onChange: (next: string) => void }) => (
    <input
      aria-label="Workflow variable"
      value={String(value ?? '')}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (text: string, options?: { name?: string }) => text.replace('{{name}}', options?.name ?? ''),
  }),
}));

const targets = [
  { key: 'shipping', title: 'Shipping fee', type: 'collection' },
  { key: 'regional', title: 'Regional tax', type: 'custom-action' },
];

function renderForm(config = {}, preset = false) {
  const save = vi.fn();
  const view = render(
    <Form initialValues={{ config }} onFinish={save}>
      {preset ? <CallPreset /> : <CallFields />}
      <Button htmlType="submit">Save</Button>
    </Form>,
  );
  return { ...view, save };
}

async function select(label: string) {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByText(label));
}

describe('Call workflow canvas', () => {
  beforeEach(() => {
    list.mockReset().mockResolvedValue({ data: { data: targets } });
  });

  it.each([LegacyPlugin, ModernPlugin])(
    'registers the call node, config forms and original result on both canvases',
    async (ClientPlugin) => {
      const registerInstruction = vi.fn();
      await ClientPlugin.prototype.load.call({ app: { pm: { get: () => ({ registerInstruction }) } } });
      expect(registerInstruction).toHaveBeenCalledWith(CALL_WORKFLOW, CallInstruction);
      const instruction = new CallInstruction();
      expect((await instruction.PresetFieldsetLoader()).default).toBe(CallPreset);
      expect((await instruction.FieldsetLoader()).default).toBe(CallFields);
      expect(instruction.useVariables({ key: 'fee', title: 'Shipping fee' })).toEqual({
        value: 'fee',
        label: 'Shipping fee',
      });
    },
  );

  it('creates a node from the preset with the collection data parameter', async () => {
    const { save } = renderForm({}, true);
    await select('Shipping fee (collection)');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ config: { workflowKey: 'shipping', inputs: { data: null } } }),
    );
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ workflowCallTargets: 1 }));
  });

  it('reopens saved inputs, clears mappings on target change and saves typed variables', async () => {
    const { save } = renderForm({ workflowKey: 'shipping', inputs: { data: 42 } });
    expect(await screen.findByDisplayValue('42')).toBeTruthy();
    await screen.findByText('Shipping fee (collection)');
    await select('Regional tax (custom-action)');
    expect(screen.queryByText('data', { selector: 'th' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Parameter name'), { target: { value: 'userId' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add parameter' }));
    fireEvent.change(screen.getByLabelText('Workflow variable'), { target: { value: '{{$context.user.id}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        config: { workflowKey: 'regional', inputs: { userId: '{{$context.user.id}}' } },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove userId' }));
    expect(screen.queryByLabelText('Workflow variable')).toBeNull();
  });

  it('resolves the saved target label when it is outside the search page', async () => {
    list.mockImplementation(async ({ filter }: { filter: { key?: string } }) => ({
      data: { data: filter.key ? [targets[0]] : [targets[1]] },
    }));
    renderForm({ workflowKey: 'shipping', inputs: {} });
    expect(await screen.findByText('Shipping fee (collection)')).toBeTruthy();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ filter: { key: 'shipping' }, workflowCallTargets: 1 }));
  });
});
