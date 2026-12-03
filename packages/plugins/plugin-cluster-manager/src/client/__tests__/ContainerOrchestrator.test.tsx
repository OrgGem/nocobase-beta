/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { message } from 'antd';
import { ContainerOrchestrator } from '../ContainerOrchestrator';

const mockRequest = vi.fn();
const mockApp = {
  apiClient: {
    request: mockRequest,
  },
  i18n: {
    t: (key: string) => key,
  },
};

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => mockApp,
}));

describe('ContainerOrchestrator unconfigured state', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('shows Orchestrator Not Connected without pinging adapter or showing errors when config is unset', async () => {
    const errorSpy = vi.spyOn(message, 'error');
    mockRequest.mockImplementation(async (config: { url?: string }) => {
      if (config.url === '/workerOrchestrator:getSettings') {
        return { data: { adapterType: 'none' } };
      }
      if (config.url === '/workerQueueMappings:scanQueues') {
        return { data: { discovered: [] } };
      }
      throw new Error(`Unexpected request: ${config.url}`);
    });

    render(<ContainerOrchestrator />);

    await waitFor(() => {
      expect(screen.getByText('Orchestrator Not Connected')).toBeDefined();
    });

    const calledUrls = mockRequest.mock.calls.map(([cfg]) => cfg.url);
    expect(calledUrls).toContain('/workerOrchestrator:getSettings');
    expect(calledUrls).not.toContain('/workerOrchestrator:ping');
    expect(calledUrls).not.toContain('/orchestratorStacks:list');
    expect(calledUrls).not.toContain('/workerOrchestrator:containers');
    expect(calledUrls).not.toContain('/workerOrchestrator:networks');
    expect(errorSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => {
      expect(
        mockRequest.mock.calls.filter(([cfg]) => cfg.url === '/workerOrchestrator:getSettings').length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(mockRequest.mock.calls.map(([cfg]) => cfg.url)).not.toContain('/workerOrchestrator:ping');

    errorSpy.mockRestore();
  });

  it('checks adapter connectivity and loads stacks once an adapter is configured', async () => {
    mockRequest.mockImplementation(async (config: { url?: string }) => {
      if (config.url === '/workerOrchestrator:getSettings') {
        return { data: { adapterType: 'docker' } };
      }
      if (config.url === '/workerOrchestrator:ping') {
        return { data: { adapter: 'docker', connected: true, leader: true } };
      }
      if (config.url === '/orchestratorStacks:list') {
        return { data: { data: [] } };
      }
      if (config.url === '/workerQueueMappings:scanQueues') {
        return { data: { discovered: [] } };
      }
      return { data: {} };
    });

    render(<ContainerOrchestrator />);

    await waitFor(() => {
      expect(screen.getByText('No stacks configured')).toBeDefined();
    });

    const calledUrls = mockRequest.mock.calls.map(([cfg]) => cfg.url);
    expect(calledUrls).toContain('/workerOrchestrator:ping');
    expect(calledUrls).toContain('/orchestratorStacks:list');
  });

  it('hides the discovered legacy sandbox preset on creation and preserves existing stack settings on edit', async () => {
    const legacy = {
      id: 1,
      name: 'legacy-worker',
      adapter: 'docker',
      workerMode: 'skill-hub:sandbox',
      envVars: { SKILL_HUB_SANDBOX: 'true' },
      desiredReplicas: 1,
      enabled: true,
    };
    mockRequest.mockImplementation(async ({ url }: { url: string }) => {
      if (url === '/workerOrchestrator:getSettings') return { data: { adapterType: 'docker' } };
      if (url === '/workerOrchestrator:ping') return { data: { adapter: 'docker', connected: true, leader: true } };
      if (url === '/orchestratorStacks:list') return { data: { data: [legacy] } };
      if (url === '/workerQueueMappings:scanQueues')
        return {
          data: {
            discovered: [{ name: 'skill-hub.task', label: 'Discovered sandbox', description: 'Legacy sandbox' }],
          },
        };
      return { data: {} };
    });
    render(<ContainerOrchestrator />);
    await screen.findByText('legacy-worker');
    fireEvent.click(screen.getByRole('button', { name: /New worker stack/ }));
    let dialog = await screen.findByRole('dialog');
    const queues = within(dialog).getByLabelText('Processes / queues');
    fireEvent.mouseDown(queues);
    fireEvent.change(queues, { target: { value: 'sandbox' } });
    expect(screen.queryByText('Discovered sandbox (skill-hub:sandbox)')).toBeNull();
    expect(screen.queryByText('Skill Sandbox (legacy) (skill-hub:sandbox)')).toBeNull();
    fireEvent.change(queues, { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: '/orchestratorStacks:create',
          data: expect.objectContaining({ envVars: { APP_PORT: '13000' } }),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Edit worker stack' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Skill Sandbox (legacy) (skill-hub:sandbox)')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: '/orchestratorStacks:update',
          data: expect.objectContaining({ workerMode: legacy.workerMode, envVars: legacy.envVars }),
        }),
      ),
    );
  });
});
