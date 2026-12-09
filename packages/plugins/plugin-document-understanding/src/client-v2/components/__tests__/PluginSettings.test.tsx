// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { render, screen } from '@testing-library/react';
import { PluginSettings } from '../PluginSettings';

const api = { request: vi.fn() };
const translate = (key: string) => key;
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({ api }) }));
vi.mock('../../locale', () => ({ useT: () => translate }));
vi.mock('../ServiceConfigTab', () => ({ ServiceConfigTab: () => <div>Engine settings</div> }));
vi.mock('../ApiKeysTab', () => ({ ApiKeysTab: () => <div>Role settings</div> }));
vi.mock('../EndpointsTab', () => ({ EndpointsTab: () => <div>Connections</div> }));
vi.mock('../FlowsPage', () => ({ FlowsPage: () => <div>Flow editor</div> }));
vi.mock('../RequestsPage', () => ({
  RequestsPage: ({ roleName }: { roleName: string }) => <div>Requests for {roleName}</div>,
}));

function capabilities(manage: boolean) {
  api.request.mockImplementation(async ({ url }: { url: string }) => ({
    data: { data: url.endsWith('getMyRoles') ? [{ roleName: 'operator', tenantId: 'tenant-a' }] : { manage } },
  }));
}
beforeEach(() => {
  api.request.mockReset();
});

it('opens the requests workspace for runtime users without exposing management tabs', async () => {
  capabilities(false);
  render(<PluginSettings />);
  expect(await screen.findByText('Requests for operator')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Requests' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('tab', { name: 'Flows' })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Settings' })).toBeNull();
});

it('keeps the embedded workspace compact and shows management only when the server permits it', async () => {
  capabilities(true);
  const view = render(<PluginSettings embedded />);
  expect(await screen.findByRole('tab', { name: 'Flows' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Settings' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Document Understanding' })).toBeNull();
  const root = view.container.firstElementChild as HTMLElement;
  expect(root.style.padding).toBe('0px');
  expect(root.style.minHeight).toBe('');
  expect(api.request.mock.calls.every(([request]) => !request.method || request.method === 'GET')).toBe(true);
});

it('keeps management hidden when capability loading fails', async () => {
  api.request.mockRejectedValue(new Error('Forbidden'));
  render(<PluginSettings />);
  expect(await screen.findByText('Forbidden')).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Settings' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Document Understanding' })).toBeTruthy();
});
