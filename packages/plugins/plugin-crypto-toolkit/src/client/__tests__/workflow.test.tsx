/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Form, type FormInstance } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginCryptoToolkitClient as ModernPlugin } from '../../client-v2/plugin';
import { PluginCryptoToolkitClient as LegacyPlugin } from '../plugin';
import { CryptoToolkitInstruction as ModernInstruction } from '../../client-v2/workflow-instruction';
import { CryptoToolkitInstruction as LegacyInstruction } from '../workflow-instruction';
import CryptoWorkflowFields from '../../client-v2/components/CryptoWorkflowFields';
import { CRYPTO_DEFAULTS, CRYPTO_INSTRUCTION_TYPE } from '../../shared/workflow';

vi.mock('@nocobase/client', () => ({ Plugin: class {} }));
vi.mock('@nocobase/client-v2', () => ({ Application: class {}, Plugin: class {} }));
vi.mock('@nocobase/flow-engine', () => ({ tExpr: (key: string) => key }));
vi.mock('../../client-v2/locale', () => ({ NAMESPACE: 'plugin-crypto-toolkit', useT: () => (key: string) => key }));
vi.mock('@nocobase/plugin-workflow/client', () => ({
  WorkflowVariableInput: () => null,
  WorkflowVariableTextArea: () => null,
}));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class {},
  WorkflowVariableInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  WorkflowVariableTextArea: ({
    autoSize: _autoSize,
    ...props
  }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { autoSize?: unknown }) => <textarea {...props} />,
}));

afterEach(cleanup);

describe('crypto workflow clients', () => {
  it.each([true, false])('registers both canvases and tolerates workflow being disabled (%s)', async (enabled) => {
    const registerInstruction = vi.fn();
    const settings = { add: vi.fn(), addMenuItem: vi.fn(), addPageTabItem: vi.fn() };
    const context = {
      app: { pm: { get: () => (enabled ? { registerInstruction } : undefined) }, pluginSettingsManager: settings },
      pluginSettingsManager: settings,
      t: (key: string) => key,
    };
    await ModernPlugin.prototype.load.call(context);
    await LegacyPlugin.prototype.load.call(context);
    expect(registerInstruction).toHaveBeenCalledTimes(enabled ? 2 : 0);
    if (enabled) {
      expect(registerInstruction).toHaveBeenCalledWith(CRYPTO_INSTRUCTION_TYPE, ModernInstruction);
      expect(registerInstruction).toHaveBeenCalledWith(CRYPTO_INSTRUCTION_TYPE, LegacyInstruction);
    }
    expect(settings.add).toHaveBeenCalledTimes(4);
    expect(settings.addPageTabItem).toHaveBeenCalledTimes(3);
  });

  it('shares defaults, output variable shape and test support between canvases', async () => {
    for (const instruction of [new ModernInstruction(), new LegacyInstruction()]) {
      expect(instruction.createDefaultConfig()).toEqual(CRYPTO_DEFAULTS);
      expect(instruction.useVariables({ key: 'encrypted', title: 'Encrypted' })).toEqual({
        value: 'encrypted',
        label: 'Encrypted',
      });
      expect(instruction.testable).toBe(true);
      expect((await instruction.FieldsetLoader()).default).toBe(CryptoWorkflowFields);
    }
    expect(new LegacyInstruction().fieldset.keyRef.required).toBe(true);
  });

  it('loads saved config, switches key sources and preserves workflow expressions on submit', async () => {
    let form: FormInstance;
    const config = {
      ...CRYPTO_DEFAULTS,
      operation: 'decrypt',
      keySource: 'env',
      keyMode: 'raw',
      keyEncoding: 'hex',
      algorithm: 'aes-256-cbc',
      keyRef: 'PARTNER_AES',
      input: '{{$context.ciphertext}}',
      autoParseJson: false,
    };
    function Wrapper() {
      [form] = Form.useForm();
      return (
        <Form form={form} initialValues={{ config }}>
          <CryptoWorkflowFields />
        </Form>
      );
    }
    render(<Wrapper />);
    expect(screen.getByLabelText('Key reference')).toHaveValue('PARTNER_AES');
    expect(screen.getByLabelText('Input')).toHaveValue('{{$context.ciphertext}}');
    expect(screen.getByRole('checkbox', { name: 'Auto-parse JSON' })).not.toBeChecked();
    expect(screen.getByText('Key encoding')).toBeTruthy();
    expect(screen.getByText(/CBC is for compatibility/)).toBeTruthy();
    await act(async () => {
      expect((await form.validateFields()).config).toMatchObject(config);
    });
    act(() => form.setFieldValue(['config', 'keyMode'], 'hash'));
    await waitFor(() => expect(screen.queryByText('Key encoding')).toBeNull());
    act(() => form.setFieldValue(['config', 'keySource'], 'key'));
    await waitFor(() => expect(screen.queryByText('Key processing')).toBeNull());
    await act(async () => {
      expect((await form.validateFields()).config.input).toBe(config.input);
    });
  });
});
