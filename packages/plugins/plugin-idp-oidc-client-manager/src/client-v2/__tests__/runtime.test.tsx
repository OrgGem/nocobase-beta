// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { createMockClient } from '@nocobase/client-v2';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Outlet } from 'react-router-dom';
import Plugin from '../index';

afterEach(cleanup);

it('loads the settings route in the native v2 app and saves through its API context', async () => {
  const app = createMockClient({
    plugins: [Plugin],
    router: { type: 'memory', initialEntries: ['/admin/settings/idp-oidc-client-manager/applications'] },
  });
  app.router.add('admin', { path: '/admin', Component: Outlet });
  app.router.add('admin.settings', { path: '/admin/settings', Component: Outlet });
  const client = {
    id: '90071992547409933',
    name: 'Native v2 application',
    clientId: 'native-v2',
    clientType: 'confidential',
    provider: 'custom',
    tokenEndpointAuthMethod: 'client_secret_post',
    redirectUris: ['https://app.example/callback'],
    postLogoutRedirectUris: ['https://app.example/logout'],
    scopes: ['openid', 'offline_access'],
    allowDynamicLoopbackPort: false,
    enabled: true,
  };
  app.apiMock.onGet('oidcClientManager:list').reply(200, { data: [client] });
  app.apiMock.onGet('oidcClientManager:providerInfo').reply(200, {
    data: {
      defaultProvider: 'custom',
      providers: { custom: { issuer: 'https://idp.example/api/oidc', supportedScopes: ['openid', 'offline_access'] } },
    },
  });
  app.apiMock.onPost('oidcClientManager:update/90071992547409933').reply(200, { data: client });
  const Root = app.getRootComponent();
  render(<Root />);

  expect(await screen.findByText(client.name)).toBeDefined();
  expect(app.pluginSettingsManager.get('idp-oidc-client-manager.applications')).toMatchObject({
    aclSnippet: 'pm.plugin-idp-oidc-client-manager.admin',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
  await waitFor(() => expect(app.apiMock.history.post).toHaveLength(1));
  expect(JSON.parse(app.apiMock.history.post[0].data)).toMatchObject({
    clientId: client.clientId,
    provider: 'custom',
    clientType: 'confidential',
    tokenEndpointAuthMethod: 'client_secret_post',
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    scopes: client.scopes,
  });
});
