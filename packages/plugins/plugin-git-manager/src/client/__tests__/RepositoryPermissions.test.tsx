/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { vi, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RepositoryPermissions } from '../../shared/RepositoryPermissions';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  return {
    request,
    apiClient: { request },
    t: (key: string, values?: Record<string, string>) =>
      key.replace(/{{(\w+)}}/g, (_, name: string) => values?.[name] || name),
  };
});
vi.mock('@nocobase/client-v2', () => ({ useApp: () => ({ apiClient: mocks.apiClient }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));

beforeEach(() => {
  mocks.request.mockReset();
  mocks.request.mockResolvedValue({
    data: {
      data: {
        read: [],
        write: [],
        repositories: [{ id: 1, name: 'Example', repoUrl: 'https://example.invalid/repo.git' }],
      },
    },
  });
});
afterEach(cleanup);

it('loads permission-editor metadata without depending on the scoped collection endpoint', async () => {
  render(<RepositoryPermissions activeRole={{ name: 'admin' }} />);
  expect(await screen.findByRole('checkbox', { name: 'Read access to Example' })).not.toBeChecked();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({ url: 'gitManager:rolePermissions' }));
});

it('serializes edits and applies saved permissions after the request completes', async () => {
  render(<RepositoryPermissions activeRole={{ name: 'admin' }} />);
  const read = await screen.findByRole('checkbox', { name: 'Read access to Example' });
  let complete: (value: unknown) => void;
  mocks.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  fireEvent.click(read);
  expect(read).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Write access to Example' })).toBeDisabled();
  expect(mocks.request).toHaveBeenLastCalledWith(
    expect.objectContaining({
      url: 'gitManager:updateRolePermissions',
      data: { roleName: 'admin', values: { read: [1], write: [] } },
    }),
  );
  await act(async () => {
    complete({ data: { data: 'ok' } });
  });
  await waitFor(() => expect(read).toBeChecked());
  expect(read).not.toBeDisabled();
});
