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
import { Form, Input } from 'antd';
import { vi } from 'vitest';
import { RegisterCallback, WaitCallback } from '../../client-v2/instructions';
import LegacyPlugin from '../index';
import ModernPlugin from '../../client-v2';
import { DEFAULT_TIMEOUT, MAX_TIMEOUT, REGISTER, WAIT } from '../../constants';

vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class {},
  WorkflowTypedVariableInput: (props: React.ComponentProps<typeof Input>) => <Input {...props} />,
}));
vi.mock('@nocobase/client', () => ({ Plugin: class {} }));
vi.mock('@nocobase/client-v2', () => ({ Plugin: class {} }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('registers both instructions on each workflow canvas', async () => {
  for (const Plugin of [LegacyPlugin, ModernPlugin]) {
    const registerInstruction = vi.fn();
    await Plugin.prototype.load.call({ app: { pm: { get: () => ({ registerInstruction }) } } });
    expect(registerInstruction.mock.calls).toEqual([
      [REGISTER, RegisterCallback],
      [WAIT, WaitCallback],
    ]);
  }
});

it('edits registration, deadline, reference and wait settings and exposes the result fields', async () => {
  const register = new RegisterCallback();
  const wait = new WaitCallback();
  const { default: RegisterFields } = await register.FieldsetLoader();
  const { default: WaitFields } = await wait.FieldsetLoader();
  const finish = vi.fn();
  render(
    <Form onFinish={finish}>
      <RegisterFields />
      <WaitFields />
      <button type="submit">Save</button>
    </Form>,
  );
  const timeout = screen.getByRole('spinbutton', { name: 'Callback timeout in seconds' });
  expect(timeout).toHaveValue(String(DEFAULT_TIMEOUT));
  expect(timeout).toHaveAttribute('aria-valuemax', String(MAX_TIMEOUT));
  fireEvent.change(screen.getByLabelText('Integration user ID'), { target: { value: '42' } });
  fireEvent.change(screen.getByLabelText('Reference field in callback body'), { target: { value: 'orderId' } });
  fireEvent.change(screen.getByLabelText('Expected reference value'), { target: { value: 'DH-42' } });
  fireEvent.change(screen.getByLabelText('Wait ID from registration'), {
    target: { value: '{{$jobsMapByNodeKey.register.waitId}}' },
  });
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() =>
    expect(finish).toHaveBeenCalledWith({
      config: {
        userId: '42',
        timeoutSeconds: DEFAULT_TIMEOUT,
        referenceField: 'orderId',
        referenceValue: 'DH-42',
        waitId: '{{$jobsMapByNodeKey.register.waitId}}',
        continueOnTimeout: true,
      },
    }),
  );
  expect(register.useVariables({ key: 'reg' }).children.map((option) => option.value)).toEqual([
    'waitId',
    'callbackPath',
    'expiresAt',
  ]);
  expect(wait.useVariables({ key: 'wait' }).children.map((option) => option.value)).toEqual([
    'outcome',
    'body',
    'waitId',
  ]);
});

it('requires both reference field and expected value when either is provided', async () => {
  const register = new RegisterCallback();
  const { default: RegisterFields } = await register.FieldsetLoader();
  const finish = vi.fn();
  render(
    <Form onFinish={finish}>
      <RegisterFields />
      <button type="submit">Save</button>
    </Form>,
  );
  fireEvent.change(screen.getByLabelText('Integration user ID'), { target: { value: '42' } });
  fireEvent.change(screen.getByLabelText('Reference field in callback body'), { target: { value: 'orderId' } });
  fireEvent.click(screen.getByText('Save'));
  expect(await screen.findByText('Invalid reference field or value')).toBeTruthy();
  expect(finish).not.toHaveBeenCalled();
});
