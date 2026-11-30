/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { InteractionView, type InteractionApi } from '../InteractionPage';

vi.mock('@nocobase/client-v2', () => ({ useApp: vi.fn() }));
vi.mock('@nocobase/flow-engine', () => ({ useFlowEngine: vi.fn() }));
afterEach(cleanup);
const t = (key: string) => key;

function SignIn() {
  const location = useLocation();
  return <div>Sign in: {location.search}</div>;
}

function mount(api: InteractionApi) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={['/oidc-provider/interaction/test-uid']}>
        <Routes>
          <Route path="/oidc-provider/interaction/:uid" element={<InteractionView api={api} appName="main" t={t} />} />
          <Route path="/signin" element={<SignIn />} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
}

function apiWithToken(token = 'nb-session') {
  return { auth: { getToken: () => token, getAuthenticator: () => 'basic', setToken: vi.fn() }, request: vi.fn() };
}

describe('OIDC interaction bridge', () => {
  it('displays consent and sends an explicit decision with the session and XSRF header', async () => {
    const api = apiWithToken();
    api.request.mockResolvedValue({ data: { prompt: 'consent', clientName: 'Example app', scopes: 'openid email' } });
    mount(api);
    expect(await screen.findByText('Example app')).toBeDefined();
    expect(api.request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(2));
    expect(api.request.mock.calls[1][0]).toMatchObject({
      url: 'oidc/interaction/test-uid',
      method: 'post',
      withCredentials: true,
      data: { action: 'consent' },
      headers: { 'X-OIDC-Interaction': '1', Authorization: 'Bearer nb-session' },
    });
  });

  it('sends unauthenticated users to NocoBase sign-in with a local return path', async () => {
    const api = apiWithToken('');
    api.request.mockResolvedValue({ data: { prompt: 'login' } });
    mount(api);
    expect((await screen.findByText(/Sign in:/)).textContent).toContain(
      'redirect=%2Foidc-provider%2Finteraction%2Ftest-uid',
    );
    expect(api.request).toHaveBeenCalledTimes(1);
  });

  it('bridges a login once in StrictMode and honors forced reauthentication', async () => {
    const api = apiWithToken();
    api.request
      .mockResolvedValueOnce({ data: { prompt: 'login' } })
      .mockResolvedValueOnce({ data: { prompt: 'login', reauthenticate: true } });
    mount(api);
    await screen.findByText(/Sign in:/);
    expect(api.request).toHaveBeenCalledTimes(2);
    expect(api.request.mock.calls[1][0].data).toEqual({ action: 'login' });
    expect(api.auth.setToken).toHaveBeenCalledWith('');
  });

  it('shows a safe error when the interaction has expired', async () => {
    const api = apiWithToken();
    api.request.mockRejectedValue(new Error('internal secret'));
    mount(api);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Authorization failed. Start sign-in again from your application.',
    );
    expect(screen.queryByText('internal secret')).toBeNull();
  });
});
