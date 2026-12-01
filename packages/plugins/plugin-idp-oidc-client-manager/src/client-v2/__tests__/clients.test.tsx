// SPDX-License-Identifier: Apache-2.0

import { createMockClient } from '@nocobase/client-v2';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import Page from '../shared/OidcClientsPage';
import LegacyPage from '../../shared/OidcClientsPage';

afterEach(cleanup);
const t = (key: string) => key;
describe.each([
  ['v1', LegacyPage],
  ['v2', Page],
] as const)('%s OIDC client manager with native record IDs', (_runtime, ClientPage) => {
  it('renders a string-ID client and preserves its exact ID on update', async () => {
    const app = createMockClient();
    const client = {
      id: '90071992547409933',
      name: 'Desktop client',
      clientId: 'desktop',
      clientType: 'public',
      redirectUris: ['http://127.0.0.1/callback'],
      postLogoutRedirectUris: [],
      scopes: ['openid'],
      allowDynamicLoopbackPort: true,
      enabled: true,
    };
    app.apiMock.onGet('oidcClientManager:list').reply(200, { data: [client] });
    app.apiMock.onGet('oidcClientManager:providerInfo').reply(200, { data: {} });
    app.apiMock.onPost('oidcClientManager:update/90071992547409933').reply(200, { data: client });
    render(<ClientPage api={app.apiClient} t={t} />);
    expect(await screen.findByText('Desktop client')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() => expect(app.apiMock.history.post).toHaveLength(1));
    expect(app.apiMock.history.post[0].url).toBe('oidcClientManager:update/90071992547409933');
    expect(JSON.parse(app.apiMock.history.post[0].data)).toMatchObject({
      clientType: 'public',
      tokenEndpointAuthMethod: 'none',
    });
  });

  it('creates a public client with tokenEndpointAuthMethod none even when legacy record had client_secret_basic', async () => {
    const app = createMockClient();
    app.apiMock.onGet('oidcClientManager:list').reply(200, { data: [] });
    app.apiMock.onGet('oidcClientManager:providerInfo').reply(200, {
      data: { defaultProvider: 'custom', providers: { custom: { issuer: 'https://idp.example/api/oidc' } } },
    });
    app.apiMock.onPost('oidcClientManager:create').reply(200, { data: { id: '1' } });
    render(<ClientPage api={app.apiClient} t={t} />);
    fireEvent.click(await screen.findByRole('button', { name: /Add application/ }));
    const inputs = await screen.findAllByRole('textbox');
    fireEvent.change(inputs[0], { target: { value: 'Public SPA' } });
    fireEvent.change(inputs[1], { target: { value: 'public-spa' } });
    fireEvent.change(inputs[2], { target: { value: 'https://spa.example/callback' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(app.apiMock.history.post).toHaveLength(1));
    expect(app.apiMock.history.post[0].url).toBe('oidcClientManager:create');
    expect(JSON.parse(app.apiMock.history.post[0].data)).toMatchObject({
      name: 'Public SPA',
      clientId: 'public-spa',
      provider: 'custom',
      clientType: 'public',
      tokenEndpointAuthMethod: 'none',
      redirectUris: ['https://spa.example/callback'],
    });
  });

  it('resets a confidential secret and shows it until explicitly acknowledged', async () => {
    const app = createMockClient();
    const client = {
      id: '90071992547409933',
      name: 'Backend',
      clientId: 'backend',
      clientType: 'confidential',
      provider: 'custom',
      tokenEndpointAuthMethod: 'client_secret_basic',
      redirectUris: ['https://app.example/cb'],
      postLogoutRedirectUris: [],
      scopes: ['openid'],
      enabled: true,
    };
    app.apiMock.onGet('oidcClientManager:list').reply(200, { data: [client] });
    app.apiMock.onGet('oidcClientManager:providerInfo').reply(200, {
      data: { defaultProvider: 'custom', providers: { custom: { issuer: 'https://idp.example/api/oidc' } } },
    });
    app.apiMock
      .onPost('oidcClientManager:resetSecret/90071992547409933')
      .reply(200, { data: { clientSecret: 'one-time-test-secret' } });
    render(<ClientPage api={app.apiClient} t={t} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset secret' }));
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    expect(await screen.findByText('one-time-test-secret')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'I have saved the secret' }));
    await waitFor(() => expect(screen.queryByText('one-time-test-secret')).toBeNull());
  });
});
