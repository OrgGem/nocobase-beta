/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMockClient } from '@nocobase/client-v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskForm } from '../../shared/ui/TaskForm';
import * as apiModule from '../../shared/ui/api';
import { NAMESPACE } from '../../shared/lifecycle';
import TeamTasksClientV2 from '..';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Table block task actions', () => {
  it('registers both action models on the installed v2 client', async () => {
    const app = createMockClient();
    await app.pm.add(TeamTasksClientV2, { name: NAMESPACE });
    await app.pm.get(TeamTasksClientV2).load();
    expect(app.flowEngine.getModelClass('TeamTaskCreateAction')).toBeTruthy();
    expect(app.flowEngine.getModelClass('TeamTaskSubmitAction')).toBeTruthy();
  });
  it('opens a table row by id even when the configured columns omit its stage and revision', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const t = (key: string) => key;
    vi.spyOn(apiModule, 'useTaskText').mockReturnValue(t);
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        data: { data: { id: 19, title: 'Order import', stage: 'release', revision: 8, status: 'in_progress' } },
      })
      .mockResolvedValueOnce({ data: { data: { id: 19 } } });
    const done = vi.fn();
    render(<TaskForm api={{ request }} recordId={19} onDone={done} />);
    expect(await screen.findByText('Confirm release')).toBeTruthy();
    expect(request.mock.calls[0][0]).toMatchObject({
      url: 'tasks:get',
      params: { filterByTk: 19 },
      headers: { 'X-Data-Source': 'teamTasks' },
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Deployment 214 passed smoke checks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm release' }));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(request.mock.calls[1][0]).toMatchObject({
      url: 'teamTasks:release',
      data: { taskId: 19, revision: 8, evidence: 'Deployment 214 passed smoke checks' },
    });
  });
});
