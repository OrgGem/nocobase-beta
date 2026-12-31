// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { APIClient } from '@nocobase/sdk';
import CatalogPage from '../pages/CatalogPage';

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({ api }) }));
vi.mock('../permissions', () => ({ useSkillRegistryPermissions: () => ({ canPublish: true }) }));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('../pages/CatalogSkillDetail', () => ({ CatalogSkillDetail: () => null }));
vi.mock('../pages/VersionManagement', () => ({ VersionManagement: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('uses the authenticated catalog by default and preserves a submitted query across scopes', async () => {
  const skill = {
    id: '3',
    displayName: 'Report Builder',
    namespace: 'acme',
    slug: 'report-builder',
    visibility: 'shared',
    tags: ['reports'],
    latest: { id: '4', version: '1.2.3', channel: 'beta', runtime: 'instruction' },
  };
  api.request.mockResolvedValue({ data: { data: [skill], meta: { count: 1 } } });
  render(<CatalogPage />);
  expect(await screen.findByText('Report Builder')).toBeTruthy();
  expect(screen.getByText('beta')).toBeTruthy();
  expect(api.request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: 'skillRegistryAdmin:listCatalog',
      params: expect.objectContaining({ scope: 'all', page: 1 }),
    }),
  );
  const search = screen.getByPlaceholderText('Search skills');
  fireEvent.change(search, { target: { value: '  acme/report-builder ' } });
  await waitFor(
    () =>
      expect(api.request).toHaveBeenCalledWith(
        expect.objectContaining({
          params: expect.objectContaining({ scope: 'all', q: 'acme/report-builder' }),
        }),
      ),
    { timeout: 3000 },
  );
  fireEvent.click(screen.getByRole('tab', { name: 'My & shared skills' }));
  await waitFor(() =>
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ scope: 'mineAndShared', page: 1, q: 'acme/report-builder' }),
      }),
    ),
  );
  expect(screen.queryByText('Filter by status')).toBeNull();
});

it('retains independent OR clauses after the SDK encodes the source search URL', async () => {
  const client = new APIClient({ baseURL: 'http://localhost', storageType: 'memory' });
  const urls: URL[] = [];
  client.axios.defaults.adapter = async (config) => {
    const paramsSerializer =
      typeof config.paramsSerializer === 'function' ? { serialize: config.paramsSerializer } : config.paramsSerializer;
    urls.push(new URL(client.axios.getUri({ ...config, paramsSerializer })));
    return { config, data: { data: [], meta: { count: 0 } }, headers: {}, status: 200, statusText: 'OK' };
  };
  api.request.mockImplementation((config) => client.request(config));
  render(<CatalogPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Source skills' }));
  const input = screen.getByPlaceholderText('Search skills');
  fireEvent.change(input, { target: { value: 'acme/report' } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
  await waitFor(() => {
    const url = urls.at(-1);
    expect(url?.pathname).toBe('/skillRegistrySourceItems:list');
    expect(JSON.parse(url?.searchParams.get('filter') || '{}').$or).toEqual(
      expect.arrayContaining([
        { displayName: { $includes: 'acme/report' } },
        { externalKey: { $includes: 'acme/report' } },
        { 'package.description': { $includes: 'acme/report' } },
        { 'source.name': { $includes: 'acme/report' } },
        { $and: [{ 'package.namespace': { $includes: 'acme' } }, { 'package.slug': { $includes: 'report' } }] },
      ]),
    );
  });
});
