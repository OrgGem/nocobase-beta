// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RolePolicyEditor } from '../RolePermissionsTab';

vi.mock('../../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({}) }));

it('loads a role policy and saves explicit grants and typed defaults', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      data: {
        data: {
          roleName: 'du-client',
          enabled: true,
          tenantId: 'tenant-a',
          runtimeActions: ['read'],
          allowedBusinesses: ['document-core'],
          allowedActions: ['extract'],
          allowedPipelineIds: [7],
          requestDefaults: { model: 'fixed' },
          lockedFields: ['model'],
        },
      },
    })
    .mockResolvedValue({ data: {} });
  render(<RolePolicyEditor roleName="du-client" api={{ request }} />);
  await waitFor(() => expect((screen.getByLabelText('Tenant ID') as HTMLInputElement).value).toBe('tenant-a'));
  fireEvent.change(screen.getByLabelText('Tenant ID'), { target: { value: 'tenant-b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'docUnderstanding:saveRolePolicy',
        method: 'POST',
        data: expect.objectContaining({
          roleName: 'du-client',
          tenantId: 'tenant-b',
          runtimeActions: ['read'],
          allowedPipelineIds: [7],
          requestDefaults: { model: 'fixed' },
          lockedFields: ['model'],
        }),
      }),
    ),
  );
});

it('starts an unconfigured role disabled with no grants', async () => {
  const request = vi.fn().mockResolvedValue({ data: { data: null } });
  render(<RolePolicyEditor roleName="new-role" api={{ request }} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled());
  expect(screen.getByRole('switch')).not.toBeChecked();
  for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).not.toBeChecked();
});

it('does not permit saving an empty fallback policy after a failed load', async () => {
  const request = vi.fn().mockRejectedValue(new Error('Forbidden'));
  render(<RolePolicyEditor roleName="unreadable" api={{ request }} />);
  expect(await screen.findByText('Forbidden')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});
