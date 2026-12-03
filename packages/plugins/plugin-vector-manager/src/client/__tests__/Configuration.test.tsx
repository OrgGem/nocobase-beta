/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { App } from 'antd';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Configuration } from '../../shared/Configuration';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function fixture(configUnavailable = false) {
  const request = vi.fn(async ({ url }: { url: string; data?: Record<string, unknown> }) => {
    if (url === 'vectorManager:connection')
      return {
        data: {
          data: {
            url: 'http://controller:8790',
            hasToken: true,
            revision: 3,
            allowedOrigins: ['http://controller:8790'],
          },
        },
      };
    if (url === 'vectorManager:config') {
      if (configUnavailable) throw new Error('Controller unavailable');
      return { data: { data: { yaml: 'initial yaml', hash: 'base', history: [], recoveryRequired: false } } };
    }
    if (url === 'vectorManager:applyConfig') throw new Error('Uncertain result');
    return { data: { data: { valid: true, connected: true, vectorHealthy: true } } };
  });
  render(
    <App>
      <Configuration api={{ request }} />
    </App>,
  );
  return request;
}

describe('Configuration editor', () => {
  it('requires validation and confirmation; edits invalidate validation and failed apply preserves the draft', async () => {
    const request = fixture();
    const editor = await screen.findByLabelText('Vector YAML', { selector: 'textarea' });
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe('initial yaml'));
    const apply = screen.getByRole('button', { name: 'Apply configuration' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    fireEvent.change(editor, { target: { value: 'edited yaml' } });
    fireEvent.click(screen.getByRole('button', { name: 'Validate YAML' }));
    await waitFor(() => expect(apply.hasAttribute('disabled')).toBe(false));
    expect(request.mock.calls.some(([options]) => options.url === 'vectorManager:applyConfig')).toBe(false);
    fireEvent.change(editor, { target: { value: 'edited again' } });
    expect(apply.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Validate YAML' }));
    await waitFor(() => expect(apply.hasAttribute('disabled')).toBe(false));
    fireEvent.click(apply);
    expect(request.mock.calls.some(([options]) => options.url === 'vectorManager:applyConfig')).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:applyConfig',
        method: 'post',
        data: {
          yaml: 'edited again',
          revision: undefined,
          baseHash: 'base',
          requestId: expect.stringMatching(/^[a-f\d-]{36}$/i),
        },
      }),
    );
    await screen.findByText('Result uncertain or revision conflict; reload and inspect history before retrying');
    expect((editor as HTMLTextAreaElement).value).toBe('edited again');
  });
  it('allows repairing the connection when the controller is unavailable and keeps saved tokens hidden', async () => {
    const request = fixture(true);
    const url = await screen.findByLabelText('Controller URL');
    await waitFor(() => expect((url as HTMLInputElement).value).toBe('http://controller:8790'));
    const token = screen.getByLabelText('Management token', { selector: 'input' });
    expect((token as HTMLInputElement).value).toBe('');
    fireEvent.change(token, { target: { value: 'replacement-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'vectorManager:testConnection',
        method: 'post',
        data: { url: 'http://controller:8790', password: 'replacement-token', revision: 3 },
      }),
    );
    expect(screen.getByRole('button', { name: 'Validate YAML' }).hasAttribute('disabled')).toBe(true);
  });
});
