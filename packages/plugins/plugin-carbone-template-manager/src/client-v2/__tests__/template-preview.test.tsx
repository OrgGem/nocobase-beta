// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilePreviewerProps } from '@nocobase/plugin-file-manager/client-v2';

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  attachmentLookup: vi.fn(),
  request: vi.fn(),
  listTemplates: vi.fn(),
  createObjectURL: vi.fn(() => 'blob:carbone-test'),
  revokeObjectURL: vi.fn(),
}));

vi.mock('@nocobase/plugin-file-manager/client-v2', () => ({
  filePreviewTypes: { getTypeByFile: mocks.lookup },
}));

vi.mock('@nocobase/client', () => ({
  attachmentFileTypes: { getTypeByFile: mocks.attachmentLookup },
}));

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({
    apiClient: {
      request: mocks.request,
      resource: () => ({ list: mocks.listTemplates }),
    },
  }),
}));

vi.mock('@nocobase/flow-engine', () => ({
  useFlowEngine: () => ({
    context: {
      t: (key: string) => key,
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { TemplatePreviewModal as LegacyTemplatePreviewModal } from '../../client/components/TemplatePreviewModal';
import { TemplatePreviewModal as ModernTemplatePreviewModal } from '../components/TemplatePreviewModal';
import { TestPlaygroundTab } from '../components/TestPlaygroundTab';

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: mocks.createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: mocks.revokeObjectURL,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each([
  ['v1', LegacyTemplatePreviewModal],
  ['v2', ModernTemplatePreviewModal],
] as const)('%s Carbone TemplatePreviewModal', (_, PreviewModal) => {
  it.each([
    ['invoice.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['legacy.xls', 'application/vnd.ms-excel'],
    ['slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['report.pdf', 'application/pdf'],
    ['notes.txt', 'text/plain'],
  ])('routes %s through filePreviewTypes without duplicate extension or redundant API fetch', (filename, mimetype) => {
    mocks.attachmentLookup.mockReturnValue(undefined);
    mocks.lookup.mockReturnValue({
      Previewer: (props: FilePreviewerProps) => (
        <div role="dialog" aria-label="Registered template preview">
          <span>{props.file.filename}</span>
          <button type="button" onClick={props.onClose}>
            Close preview
          </button>
          <button type="button" onClick={() => props.onSwitchIndex?.(1)}>
            Close via switch
          </button>
        </div>
      ),
    });

    const onClose = vi.fn();
    render(
      <PreviewModal
        open={true}
        onClose={onClose}
        url="/api/carboneTemplates:download/42?versionId=7"
        filename={filename}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Registered template preview' })).toBeTruthy();
    expect(mocks.request).not.toHaveBeenCalled();

    const dotIdx = filename.lastIndexOf('.');
    const passedFile = mocks.lookup.mock.calls.at(-1)?.[0];
    expect(passedFile).toMatchObject({
      url: '/api/carboneTemplates:download/42?versionId=7',
      filename,
      name: filename,
      title: filename.slice(0, dotIdx),
      extname: filename.slice(dotIdx),
      mimetype,
    });

    fireEvent.click(screen.getByText('Close preview'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Close via switch'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('falls back to a download modal when no previewer is registered', async () => {
    mocks.attachmentLookup.mockReturnValue(undefined);
    mocks.lookup.mockReturnValue(undefined);
    mocks.request.mockResolvedValue({
      data: new Blob(['docx-bytes']),
    });

    render(
      <PreviewModal open={true} onClose={vi.fn()} url="/api/carboneTemplates:download/42" filename="contract.docx" />,
    );

    expect(
      await screen.findByText(
        'This format cannot be previewed inline. Please use the Download button to view the file.',
      ),
    ).toBeTruthy();
  });
});

describe('Carbone TestPlaygroundTab Office render preview', () => {
  it('renders generated DOCX output inline through filePreviewTypes using the rendered Blob', async () => {
    mocks.listTemplates.mockResolvedValue({
      data: {
        data: [{ id: 9, name: 'Invoice', defaultOutputFormat: 'docx', enabled: true }],
      },
    });
    const renderedBlob = new Blob(['rendered-docx']);
    mocks.request.mockResolvedValue({
      data: renderedBlob,
      headers: {
        'x-carbone-cache': 'MISS',
        'x-carbone-render-ms': '45',
        'content-disposition': 'inline; filename="Invoice.docx"',
      },
    });
    mocks.lookup.mockReturnValue({
      Previewer: (props: FilePreviewerProps) => (
        <div data-testid="inline-office-preview">
          <span>{props.file.filename}</span>
          <span>{String(props.open)}</span>
        </div>
      ),
    });

    render(<TestPlaygroundTab />);

    const comboboxes = await screen.findAllByRole('combobox');
    fireEvent.mouseDown(comboboxes[0]);
    fireEvent.click(await screen.findByText('Invoice'));

    fireEvent.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() => {
      expect(screen.getByTestId('inline-office-preview')).toBeTruthy();
    });
    expect(screen.getByText('Invoice.docx')).toBeTruthy();
    expect(screen.getByText('undefined')).toBeTruthy();

    const passedFile = mocks.lookup.mock.calls.at(-1)?.[0];
    expect(passedFile.extname).toBe('.docx');
    expect(passedFile.mimetype).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(passedFile.blob).toBeInstanceOf(Blob);
  });
});
