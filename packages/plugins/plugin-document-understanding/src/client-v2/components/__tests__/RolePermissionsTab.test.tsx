// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiKeysTab } from '../ApiKeysTab';
import { MappedRolesTab } from '../MappedRolesTab';
import { RolePolicyEditor } from '../RolePermissionsTab';

const mockApi = { request: vi.fn() };
vi.mock('../../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({ api: mockApi }) }));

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

it('loads NocoBase roles into a selector in ApiKeysTab and loads policy immediately on selection', async () => {
  mockApi.request.mockImplementation(async ({ url }: { url: string }) => {
    if (url === 'docUnderstanding:listRoles') {
      return {
        data: {
          data: [
            { name: 'root', title: 'Root', hasPolicy: false, enabled: false, tenantId: null },
            { name: 'du_operator', title: 'DU Operator', hasPolicy: true, enabled: true, tenantId: 'tenant-a' },
          ],
        },
      };
    }
    if (url === 'docUnderstanding:listLegacyProfiles') {
      return { data: { data: [] } };
    }
    if (url === 'docUnderstanding:getRolePolicy') {
      return {
        data: {
          data: {
            roleName: 'du_operator',
            enabled: true,
            tenantId: 'tenant-a',
            runtimeActions: ['read'],
            allowedBusinesses: ['document-core'],
            allowedActions: [],
            allowedPipelineIds: [],
            requestDefaults: {},
            lockedFields: [],
          },
        },
      };
    }
    return { data: { data: [] } };
  });

  render(<ApiKeysTab />);
  await waitFor(() => expect(mockApi.request).toHaveBeenCalledWith({ url: 'docUnderstanding:listRoles' }));
  expect(screen.queryByRole('button', { name: 'Load role' })).toBeNull();

  const roleSelect = screen.getByRole('combobox', { name: 'Role name' });
  fireEvent.mouseDown(roleSelect);
  const option = await screen.findByText('DU Operator (du_operator) — DU policy enabled');
  fireEvent.click(option);

  await waitFor(() =>
    expect(mockApi.request).toHaveBeenCalledWith({
      url: 'docUnderstanding:getRolePolicy',
      params: { roleName: 'du_operator' },
    }),
  );
  await waitFor(() => expect((screen.getByLabelText('Tenant ID') as HTMLInputElement).value).toBe('tenant-a'));
});

it('displays mapped DU roles in a filterable table, navigates to role detail on row click, and toggles status without navigating', async () => {
  mockApi.request.mockReset();
  mockApi.request.mockImplementation(async ({ url }: { url: string }) => {
    if (url === 'docUnderstanding:listRolePolicies') {
      return {
        data: {
          data: [
            {
              id: 1,
              roleName: 'du_rpa',
              roleTitle: 'Invoice RPA',
              roleExists: true,
              enabled: true,
              tenantId: 'tenant-finance',
              description: 'Automated invoice OCR',
              runtimeActions: ['upload', 'executePipeline'],
              allowedBusinesses: ['document-core'],
              allowedActions: [],
              allowedPipelineIds: [12],
              allowedPipelines: [{ id: 12, name: 'Invoice OCR' }],
              lockedFields: [],
              requestDefaultsCount: 0,
              userCount: 2,
              apiKeyCount: 1,
              updatedAt: '2026-12-10T01:00:00Z',
              createdAt: '2026-12-09T01:00:00Z',
            },
            {
              id: 2,
              roleName: 'du_auditor',
              roleTitle: 'Read-only Auditor',
              roleExists: true,
              enabled: false,
              tenantId: 'tenant-audit',
              description: 'Audit review only',
              runtimeActions: ['read'],
              allowedBusinesses: ['lc-checker'],
              allowedActions: [],
              allowedPipelineIds: [],
              allowedPipelines: [],
              lockedFields: [],
              requestDefaultsCount: 0,
              userCount: 5,
              apiKeyCount: 0,
              updatedAt: '2026-12-10T02:00:00Z',
              createdAt: '2026-12-09T02:00:00Z',
            },
          ],
        },
      };
    }
    return { data: { data: { ok: true } } };
  });

  const onOpenRole = vi.fn();
  render(<MappedRolesTab onOpenRole={onOpenRole} />);

  expect(await screen.findByText('Invoice RPA')).toBeTruthy();
  expect(screen.getByText('Read-only Auditor')).toBeTruthy();
  expect(screen.getByText('DU permission executePipeline')).toBeTruthy();
  expect(screen.getByText('#12 Invoice OCR')).toBeTruthy();

  // Filter by search keyword
  const searchInput = screen.getByLabelText('Search mapped roles');
  fireEvent.change(searchInput, { target: { value: 'finance' } });
  expect(screen.getByText('Invoice RPA')).toBeTruthy();
  expect(screen.queryByText('Read-only Auditor')).toBeNull();

  // Clear filters restores both
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(await screen.findByText('Read-only Auditor')).toBeTruthy();

  // Toggling status switch calls toggleRolePolicy and does NOT trigger row navigation
  const toggleSwitch = screen.getByRole('switch', { name: 'Toggle DU policy du_rpa' });
  fireEvent.click(toggleSwitch);
  await waitFor(() =>
    expect(mockApi.request).toHaveBeenCalledWith({
      url: 'docUnderstanding:toggleRolePolicy',
      method: 'POST',
      data: { roleName: 'du_rpa', enabled: false },
    }),
  );
  expect(onOpenRole).not.toHaveBeenCalled();

  // Clicking on the row switches to the detail tab for that role
  fireEvent.click(screen.getByText('Invoice RPA'));
  expect(onOpenRole).toHaveBeenCalledWith('du_rpa');
});
