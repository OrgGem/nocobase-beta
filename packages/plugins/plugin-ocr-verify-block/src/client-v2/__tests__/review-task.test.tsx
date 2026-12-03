/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { OcrVerifyBlock } from '../components/OcrVerifyBlock';
import { withReviewDetail } from '../ReviewTask';

const { request, refresh } = vi.hoisted(() => ({ request: vi.fn(), refresh: vi.fn() }));
vi.mock('@nocobase/client-v2', () => ({ useApp: () => ({ apiClient: { request } }) }));
vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => ({ record: { id: 52 }, collection: { name: 'workflowManualTasks' } }),
}));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('../components/PdfJsViewer', () => ({
  PdfJsViewer: ({ selected }: { selected?: { page: number } }) => <div>Page {selected?.page}</div>,
}));
const Detail = withReviewDetail(
  () => <div>Original manual detail</div>,
  () => ({ record: { id: 41 }, refresh }),
);
const items = [1, 2].map((page) => ({ id: 'total', key: 'Total', path: String(page), value: 'before', page }));
const task = { ocr: true, title: 'Invoice', reviewer: 'Mai', items, edits: [], readOnly: false };
beforeEach(() => {
  request.mockReset();
  refresh.mockReset();
});
it('dispatches ordinary todos to the existing detail', async () => {
  request.mockResolvedValue({ data: { data: { ocr: false } } });
  render(<Detail />);
  expect(await screen.findByText('Original manual detail')).toBeTruthy();
});
it('opens a saved draft, selects the matching page and accepts current unsaved edits', async () => {
  let closed = false;
  request.mockImplementation(async ({ url }) => {
    if (url === 'workflowManualTasks:submit') {
      closed = true;
      return { data: {} };
    }
    return {
      data: {
        data: {
          ...task,
          edits: [{ path: '2', value: closed ? 'confirmed' : 'draft' }],
          readOnly: closed,
          decision: closed ? 'accepted' : undefined,
        },
      },
    };
  });
  render(
    <App>
      <Detail />
    </App>,
  );
  const input = await screen.findByDisplayValue('draft');
  fireEvent.focus(input);
  expect(screen.getByText('Page 2')).toBeTruthy();
  fireEvent.change(input, { target: { value: 'confirmed' } });
  fireEvent.click(screen.getByText('Accept'));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: 'workflowManualTasks:submit',
      params: { filterByTk: '41' },
      data: { result: { _: 'accept', ocr: { edits: [{ path: '2', value: 'confirmed' }] } } },
    }),
  );
  expect(screen.getByDisplayValue('before')).toHaveProperty('disabled', true);
});
it('keeps edits available when submission fails', async () => {
  request.mockImplementation(async ({ url }) => {
    if (url === 'workflowManualTasks:submit') throw Error('offline');
    return { data: { data: task } };
  });
  render(
    <App>
      <Detail />
    </App>,
  );
  fireEvent.change((await screen.findAllByLabelText('Total'))[0], { target: { value: 'retry me' } });
  fireEvent.click(screen.getByText('Save draft'));
  await screen.findByText('Failed to submit OCR verification');
  expect(screen.getByDisplayValue('retry me')).toHaveProperty('disabled', false);
});

it('embeds the current workflow task on a v2 record page and saves its draft', async () => {
  request.mockResolvedValue({ data: { data: task } });
  render(
    <App>
      <OcrVerifyBlock sourceMode="workflowTask" />
    </App>,
  );
  fireEvent.change((await screen.findAllByLabelText('Total'))[1], { target: { value: 'updated' } });
  fireEvent.click(screen.getByText('Save draft'));
  await screen.findByText('Draft saved');
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: 'workflowManualTasks:submit',
      params: { filterByTk: '52' },
      data: { result: { _: 'saveDraft', ocr: { edits: [{ path: '2', value: 'updated' }] } } },
    }),
  );
});
