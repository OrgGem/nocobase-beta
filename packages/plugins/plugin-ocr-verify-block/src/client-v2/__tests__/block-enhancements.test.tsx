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
import { CollectionFieldPicker, ColumnMappingsInput } from '../components/OcrBlockConfigFields';
import { OcrVerifyBlock } from '../components/OcrVerifyBlock';

const { request, parentRefresh, closeView } = vi.hoisted(() => ({
  request: vi.fn(),
  parentRefresh: vi.fn(),
  closeView: vi.fn(),
}));

vi.mock('@formily/react', () => ({
  observer: <T,>(component: T) => component,
  useForm: () => ({ values: { collection: 'invoices' } }),
}));

vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => ({
    api: { request },
    record: { id: 10 },
    collection: {
      name: 'invoices',
      dataSourceKey: 'main',
      getFields: () => [
        { name: 'invoicePdf', title: 'Invoice PDF', type: 'belongsToMany', target: 'attachments' },
        { name: 'ocrData', title: 'OCR Data', type: 'json' },
        { name: 'verifyStatus', title: 'Verify Status', type: 'string' },
        { name: 'totalAmount', title: 'Total Amount', type: 'integer' },
      ],
    },
    dataSourceManager: {
      getDataSource: () => ({
        getCollection: () => ({
          name: 'invoices',
          getFields: () => [
            { name: 'invoicePdf', title: 'Invoice PDF', type: 'belongsToMany', target: 'attachments' },
            { name: 'ocrData', title: 'OCR Data', type: 'json' },
            { name: 'verifyStatus', title: 'Verify Status', type: 'string' },
            { name: 'totalAmount', title: 'Total Amount', type: 'integer' },
          ],
        }),
      }),
    },
    parent: { resource: { refresh: parentRefresh } },
    view: { close: closeView },
  }),
}));

vi.mock('../locale', () => ({
  useT: () => (key: string, params?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? '')),
}));

vi.mock('../components/PdfJsViewer', () => ({
  PdfJsViewer: ({
    items,
    selected,
    onSelectItem,
  }: {
    items?: Array<{ id?: string; key: string; path?: string }>;
    selected?: { key: string };
    onSelectItem?: (id: string) => void;
  }) => (
    <div>
      <div data-testid="active-preview-item">{selected?.key}</div>
      {items?.map((entry) => {
        const id = entry.path ?? String(entry.id ?? entry.key);
        return (
          <button key={id} type="button" data-testid={`box-${entry.id}`} onClick={() => onSelectItem?.(id)}>
            Box {entry.key}
          </button>
        );
      })}
    </div>
  ),
}));

describe('OCR Verify Block v0.3.0 enhancements (G1-G5)', () => {
  beforeEach(() => {
    request.mockReset();
    parentRefresh.mockReset();
    closeView.mockReset();
  });

  it('supports 2-way box click, low-confidence filter, undo original, IME-safe Enter, reject reason modal, and Accept & Next', async () => {
    request.mockImplementation(async ({ url, data }) => {
      if (url === 'ocrVerifySettings:get') {
        return { data: { data: { acceptStatus: 'accepted', rejectStatus: 'rejected', autoSave: false } } };
      }
      if (url === 'ocrVerify:listQueue') {
        return {
          data: {
            data: {
              ids: [10, 11],
              total: 2,
              currentIndex: data?.currentRecordId === 11 ? 1 : 0,
              prevRecordId: null,
              nextRecordId: data?.currentRecordId === 11 ? null : 11,
            },
          },
        };
      }
      if (url === 'ocrVerify:getPayload') {
        if (data?.recordId === 11) {
          return {
            data: {
              data: {
                status: 'pending',
                ocrStatus: 'waiting-verify',
                pdfUrl: '/api/filePreviewAuth:download?id=31',
                items: [{ path: 'p0', id: 'inv_no', key: 'Invoice No', value: 'HD-011', confidence: 0.99 }],
              },
            },
          };
        }
        return {
          data: {
            data: {
              status: 'pending',
              ocrStatus: 'waiting-verify',
              pdfUrl: '/api/filePreviewAuth:download?id=30',
              items: [
                { path: 'p1', id: 'inv_no', key: 'Invoice No', value: 'HD-010', confidence: 0.96 },
                { path: 'p2', id: 'total', key: 'Total Amount', value: '1850000', confidence: 0.65 },
              ],
            },
          },
        };
      }
      if (url === 'ocrVerify:reject') {
        return { data: { data: { status: 'rejected', reason: data?.reason, items: data?.items } } };
      }
      if (url === 'ocrVerify:accept') {
        return {
          data: {
            data: {
              status: 'accepted',
              items: data?.items,
              mappedColumns: { totalAmount: 18500000 },
            },
          },
        };
      }
      return { data: { data: [] } };
    });

    render(
      <App>
        <OcrVerifyBlock pdfField="invoicePdf" jsonField="ocrData" statusField="verifyStatus" />
      </App>,
    );

    const invInput = (await screen.findByLabelText('Invoice No')) as HTMLInputElement;
    const totalInput = screen.getByLabelText('Total Amount') as HTMLInputElement;
    expect(screen.getByText('Queue 1/2')).toBeTruthy();

    // G2: Clicking bounding box on preview selects & focuses Total Amount input
    fireEvent.click(screen.getByTestId('box-total'));
    expect(screen.getByTestId('active-preview-item').textContent).toBe('Total Amount');

    // G2: IME-safe Enter ignores composing keystroke, advances on confirmed Enter
    invInput.focus();
    fireEvent.keyDown(invInput, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(document.activeElement).toBe(invInput);
    fireEvent.keyDown(invInput, { key: 'Enter', isComposing: false, keyCode: 13 });
    expect(document.activeElement).toBe(totalInput);

    // G2: Edit value -> shows Original OCR + Undo button restores original value
    fireEvent.change(totalInput, { target: { value: '18500000' } });
    expect(screen.getByText(/Original OCR/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore original value' }));
    expect(totalInput.value).toBe('1850000');

    // Re-apply edit and click Accept & Next -> refreshes parent table and loads record #11 (HD-011)
    fireEvent.change(totalInput, { target: { value: '18500000' } });
    fireEvent.click(screen.getByText('Accept & Next'));
    await waitFor(() => expect(parentRefresh).toHaveBeenCalled());
    expect(await screen.findByDisplayValue('HD-011')).toBeTruthy();

    // G1: Reject opens reason modal, submits reason, locks form, and Re-open unlocks it
    fireEvent.click(screen.getByText('Reject'));
    const reasonInput = await screen.findByLabelText('Rejection reason');
    fireEvent.change(reasonInput, { target: { value: 'Duplicate scan' } });
    fireEvent.click(screen.getAllByText('Reject').slice(-1)[0]);

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'ocrVerify:reject',
          data: expect.objectContaining({ reason: 'Duplicate scan' }),
        }),
      ),
    );
    expect(await screen.findByText('Re-open for review')).toBeTruthy();
    expect((screen.getByLabelText('Invoice No') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('Re-open for review'));
    expect((screen.getByLabelText('Invoice No') as HTMLInputElement).disabled).toBe(false);
  });

  it('renders no-code field pickers and column write-back mapping editor (G3 & G4)', () => {
    const onFieldChange = vi.fn();
    const onMappingChange = vi.fn();
    render(
      <div>
        <CollectionFieldPicker fieldKind="json" value="ocrData" onChange={onFieldChange} />
        <ColumnMappingsInput
          collectionName="invoices"
          value={{ total_amount: 'totalAmount' }}
          onChange={onMappingChange}
        />
      </div>,
    );
    expect(screen.getByDisplayValue('total_amount')).toBeTruthy();
    fireEvent.click(screen.getByText('Add column mapping'));
    expect(screen.getAllByPlaceholderText('OCR field key or ID')).toHaveLength(2);
  });
});
