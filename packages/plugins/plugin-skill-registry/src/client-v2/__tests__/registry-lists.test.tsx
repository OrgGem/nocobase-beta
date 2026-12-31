// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SourcesPage from '../pages/SourcesPage';
import SyncRunsPage from '../pages/SyncRunsPage';
import { VersionManagement } from '../pages/VersionManagement';

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({ api }) }));
vi.mock('../permissions', () => ({ useSkillRegistryPermissions: () => ({}) }));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each([
  { Page: SourcesPage, url: 'skillRegistrySources:list', pageSize: 20 },
  { Page: SyncRunsPage, url: 'skillRegistrySyncRuns:list', pageSize: 50 },
])('requests the second server page of $url', async ({ Page, url, pageSize }) => {
  api.request.mockResolvedValue({ data: { data: [], meta: { count: pageSize + 1 } } });
  render(<Page />);
  fireEvent.click(await screen.findByTitle('2'));
  await waitFor(() =>
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({ url, params: expect.objectContaining({ page: 2, pageSize }) }),
    ),
  );
});

it('combines the version audit channel and a serialized namespace/slug search', async () => {
  api.request.mockResolvedValue({ data: { data: [] } });
  render(<VersionManagement auditMode />);
  fireEvent.change(screen.getByPlaceholderText('Filter by channel'), { target: { value: 'beta' } });
  const search = screen.getByPlaceholderText('Search skill or version');
  fireEvent.change(search, { target: { value: 'acme/report' } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
  await waitFor(() => {
    const { params } = api.request.mock.calls.at(-1)[0];
    expect(JSON.parse(params.filter)).toEqual({
      channel: 'beta',
      $or: expect.arrayContaining([
        { version: { $includes: 'acme/report' } },
        { $and: [{ 'package.namespace': { $includes: 'acme' } }, { 'package.slug': { $includes: 'report' } }] },
      ]),
    });
  });
});
