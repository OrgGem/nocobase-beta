// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RequestComposer } from '../RequestComposer';

const api = { request: vi.fn() };
const translate = (key: string) => key;
vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => ({ api }) }));
vi.mock('../../locale', () => ({ useT: () => translate }));

it('reuses the submission key when retrying a response failure and pins the selected revision', async () => {
  const bodies: FormData[] = [];
  api.request.mockImplementation(async ({ url, data }: { url: string; data?: FormData }) => {
    if (url.endsWith('getWorkspaceRuntimeContext'))
      return {
        data: {
          data: {
            runtimeActions: ['executePipeline'],
            requestDefaults: {},
            lockedFields: [],
            allowedPipelineIds: [7],
          },
        },
      };
    if (url.endsWith('executePipeline')) {
      bodies.push(data);
      if (bodies.length === 1) throw new Error('Response lost');
      return { data: { data: { jobId: 99 } } };
    }
    return {
      data: { data: [{ id: 7, name: 'Invoices', enabled: true, activeRevisionId: 12, steps: [], inputSchema: {} }] },
    };
  });
  const onCreated = vi.fn();
  render(<RequestComposer roleName="operator" onClose={vi.fn()} onCreated={onCreated} />);
  const select = screen.getByRole('combobox', { name: 'Choose flow' });
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText('Invoices'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Submit request' }));
  await screen.findByText('Response lost');
  fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(99));
  expect(bodies[0].get('submissionKey')).toBe(bodies[1].get('submissionKey'));
  expect(bodies[0].get('expectedRevisionId')).toBe('12');
});
