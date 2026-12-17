// SPDX-License-Identifier: Apache-2.0

import { act, renderHook, waitFor } from '@testing-library/react';
import { useUiPathRequest } from '../hooks/useUiPathRequest';

const apiClient = { request: vi.fn().mockResolvedValue({ data: [] }) };
vi.mock('@nocobase/client-v2', () => ({ useApp: () => ({ apiClient }) }));
vi.mock('../context/InstanceContext', () => ({
  useCurrentInstance: () => ({ instanceId: 1, folderId: 2, folderReady: true }),
}));

it('keeps OData out of the NocoBase filter parameter on initial load and refresh', async () => {
  const filter = "contains(ReleaseName, 'A & B') and State eq 'Faulted'";
  const { result } = renderHook(() => useUiPathRequest('uipathJobs', 'list', { filter, top: 25 }));
  await waitFor(() => expect(result.current.data).toEqual([]));
  expect(apiClient.request).toHaveBeenCalledWith({
    url: 'uipathJobs:list',
    params: { instanceId: 1, folderId: 2, top: 25, odataFilter: filter },
  });

  await act(async () => {
    await result.current.refresh({ filter: "State eq 'Running'" });
  });
  expect(apiClient.request.mock.lastCall?.[0].params).toEqual({
    instanceId: 1,
    folderId: 2,
    top: 25,
    odataFilter: "State eq 'Running'",
  });

  await act(async () => {
    await result.current.refresh({ filter: undefined });
  });
  expect(apiClient.request.mock.lastCall?.[0].params).not.toHaveProperty('odataFilter');
});

it('preserves structured NocoBase filters', async () => {
  const filter = { enabled: true };
  const { result } = renderHook(() => useUiPathRequest('uipathInstances', 'list', { filter }));
  await waitFor(() => expect(result.current.data).toEqual([]));
  expect(apiClient.request.mock.lastCall?.[0].params).toEqual({ instanceId: 1, folderId: 2, filter });
});
