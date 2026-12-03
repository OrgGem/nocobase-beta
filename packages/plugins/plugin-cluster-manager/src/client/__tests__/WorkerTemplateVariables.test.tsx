/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import WorkerTemplateVariables from '../WorkerTemplateVariables';

const requestMock = vi.fn();
const appMock = {
  apiClient: { request: requestMock },
  i18n: { t: (key: string) => key },
};

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => appMock,
}));

describe('WorkerTemplateVariables', () => {
  it('shows both global and per-stack legacy settings under Compatibility', async () => {
    requestMock.mockImplementation(async ({ url }: { url: string }) => ({
      data: {
        data:
          url === 'workerTemplate:list'
            ? [
                { id: 1, key: 'WORKER_IMAGE', scope: 'global', value: 'current' },
                { id: 2, key: 'SKILL_HUB_SANDBOX', scope: 'global', value: 'false' },
                { id: 3, key: 'SKILL_HUB_SANDBOX', scope: 'stack', stackId: 5, value: 'true' },
              ]
            : [{ id: 5, name: 'Historical stack' }],
      },
    }));
    render(<WorkerTemplateVariables />);
    await screen.findByText('WORKER_IMAGE');
    const active = () => within(screen.getByRole('tabpanel'));
    expect(active().queryByText('SKILL_HUB_SANDBOX')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Per-stack overrides' }));
    expect(active().queryByText('SKILL_HUB_SANDBOX')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Compatibility' }));
    expect(active().getAllByText('SKILL_HUB_SANDBOX')).toHaveLength(2);
    expect(active().getByText('Historical stack')).toBeTruthy();
  });
  it('unwraps NocoBase dataWrapping nested data envelope, opens Edit modal cleanly, and sends filterByTk on destroy', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    requestMock.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'workerTemplate:list') {
        return {
          status: 200,
          data: {
            data: {
              data: [
                {
                  id: 42,
                  key: 'CUSTOM_WORKER_FLAG',
                  value: 'enabled',
                  valueType: 'string',
                  category: 'custom',
                  scope: 'global',
                  stackId: null,
                  required: false,
                  systemManaged: false,
                  overridable: true,
                  secret: false,
                  enabled: true,
                  sort: 10,
                },
              ],
            },
          },
        };
      }
      if (url === 'orchestratorStacks:list') {
        return {
          status: 200,
          data: { data: [], meta: { count: 0 } },
        };
      }
      return { status: 200, data: { success: true } };
    });

    try {
      render(<WorkerTemplateVariables />);

      await waitFor(() => {
        expect(screen.getByText('CUSTOM_WORKER_FLAG')).toBeTruthy();
      });
      expect(screen.getByText('enabled')).toBeTruthy();

      const unmountedFormWarns = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => String(arg).includes('not connected to any Form element')),
      );
      expect(unmountedFormWarns).toHaveLength(0);

      fireEvent.click(screen.getByRole('button', { name: 'Edit worker template variable' }));
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: 'Edit worker template variable' })).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Remove worker template variable' }));

      await waitFor(() => {
        expect(requestMock).toHaveBeenCalledWith({
          url: 'workerTemplate:destroy',
          method: 'post',
          params: { filterByTk: 42 },
          data: { id: 42 },
        });
      });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
