// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { message } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { FilePreviewerProps } from '@nocobase/plugin-file-manager/client-v2';

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  legacyLookup: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
}));
vi.mock('@nocobase/plugin-file-manager/client', () => ({
  filePreviewTypes: { getTypeByFile: mocks.legacyLookup },
}));
vi.mock('@nocobase/plugin-file-manager/client-v2', () => ({
  filePreviewTypes: { getTypeByFile: mocks.lookup },
}));
vi.mock('@nocobase/client', () => ({
  useAPIClient: () => ({ auth: { token: 'test-token' }, axios: { defaults: { baseURL: '/api' } } }),
}));
vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({ apiClient: { auth: { token: 'test-token' }, axios: { defaults: { baseURL: '/api' } } } }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const directory = { id: 17, name: 'Documents', allowedActions: ['view', 'download', 'upload'] };
function useBrowserMock() {
  return {
    directories: [directory],
    currentDir: directory,
    currentPath: '',
    loading: false,
    dirLoading: false,
    files: ['report.docx', 'sheet.xlsx', 'slides.pptx', 'report.pdf', 'notes.txt', 'legacy.xls', 'banner.avif'].map(
      (name) => ({
        name,
        path: `folder/${name}`,
        type: 'file',
        size: 10,
        modifiedAt: 0,
      }),
    ),
    downloadFile: mocks.download,
    uploadFiles: mocks.upload,
    currentPage: 1,
    pageSize: 20,
    totalItems: 7,
    searchText: '',
  };
}
vi.mock('../hooks/useFileBrowser', () => ({ useFileBrowser: () => useBrowserMock() }));
vi.mock('../../client-v2/hooks/useFileBrowser', () => ({ useFileBrowser: () => useBrowserMock() }));
import { FileBrowser as LegacyBrowser } from '../components/FileBrowser';
import { FileBrowser as ModernBrowser } from '../../client-v2/components/FileBrowser';
import { downloadExtStorageFile } from '../../shared/download';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe.each([
  ['v1', LegacyBrowser],
  ['v2', ModernBrowser],
] as const)('%s external file browser', (runtime, Browser) => {
  it.each(['array', 'wrapped'])(
    'retries only failed or unconfirmed uploads with %s results',
    async (format) => {
      const close = Object.assign(vi.fn(), { then: vi.fn() });
      const success = vi.spyOn(message, 'success').mockReturnValue(close);
      const error = vi.spyOn(message, 'error').mockReturnValue(close);
      onTestFinished(() => {
        success.mockRestore();
        error.mockRestore();
      });
      const first = new File(['first'], 'first.txt');
      const second = new File(['second'], 'second.txt');
      const response = (data: { success: boolean }[]) => (format === 'wrapped' ? { data } : data);
      mocks.upload
        .mockReset()
        .mockResolvedValueOnce(response([{ success: false }, { success: false }]))
        .mockResolvedValueOnce(response([{ success: true }, { success: false }]))
        .mockResolvedValueOnce(response([]))
        .mockResolvedValueOnce(response([{ success: true }]));

      render(<Browser />);
      fireEvent.click(screen.getByText('Upload'));
      const dialog = await screen.findByRole('dialog');
      const submit = within(dialog).getByRole('button', { name: 'Upload' });
      const input = dialog.querySelector('input[type=file]');
      if (!input) throw new Error('Upload input missing from dialog');
      fireEvent.change(input, { target: { files: [first, second] } });
      await within(dialog).findByText('second.txt');

      for (const attempt of [1, 2, 3]) {
        fireEvent.click(submit);
        await waitFor(() => {
          expect(error).toHaveBeenCalledTimes(attempt);
          expect(submit.classList.contains('ant-btn-loading')).toBe(false);
        });
        expect(success).not.toHaveBeenCalled();
        expect(within(dialog).getByText('second.txt')).toBeTruthy();
      }
      fireEvent.click(submit);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      expect(mocks.upload.mock.calls.map(([files]) => files.map((file: File) => file.name))).toEqual([
        ['first.txt', 'second.txt'],
        ['first.txt', 'second.txt'],
        ['second.txt'],
        ['second.txt'],
      ]);
    },
    15000,
  );

  it.each(['report.docx', 'sheet.xlsx', 'slides.pptx', 'report.pdf', 'notes.txt', 'legacy.xls', 'banner.avif'])(
    'routes %s through the registered previewer with authenticated source and close controls',
    (name) => {
      mocks.legacyLookup.mockReturnValue(undefined);
      mocks.lookup.mockReturnValue({
        Previewer: (props: FilePreviewerProps) => (
          <div role="dialog" aria-label="Registered preview">
            <span>{props.file.filename}</span>
            <button onClick={props.onClose}>Close preview</button>
            <button onClick={() => props.onSwitchIndex?.(1)}>Next preview</button>
          </div>
        ),
      });
      render(<Browser />);
      fireEvent.click(screen.getByText(name));
      expect(screen.getByRole('dialog', { name: 'Registered preview' })).toBeTruthy();
      const file = mocks.lookup.mock.calls.at(-1)?.[0];
      expect(file.filename).toBe(name);
      expect(file.directoryId).toBe(17);
      expect(file.extname).toBe('.' + name.split('.').at(-1));
      const url = new URL(file.url, 'https://portal.example');
      expect(url.pathname).toBe('/api/extStorage:download');
      expect(url.searchParams.get('directoryId')).toBe('17');
      expect(url.searchParams.get('path')).toBe(`folder/${name}`);
      expect(url.searchParams.get('mode')).toBe('inline');
      fireEvent.click(screen.getByText('Next preview'));
      expect(mocks.lookup.mock.calls.at(-1)?.[0].filename).toBe('sheet.xlsx');
      fireEvent.click(screen.getByText('Close preview'));
      expect(screen.queryByRole('dialog', { name: 'Registered preview' })).toBeNull();
    },
  );
  it('keeps an authenticated download fallback without target="_blank" when no previewer is registered', () => {
    mocks.legacyLookup.mockReturnValue(undefined);
    mocks.lookup.mockReturnValue(undefined);
    render(<Browser />);
    fireEvent.click(screen.getByText('report.docx'));
    expect(screen.getByText('Preview not available for this file type')).toBeTruthy();
    const downloadButton = screen.getByRole('button', { name: 'Download' });
    expect(downloadButton.getAttribute('target')).toBeNull();
    fireEvent.click(downloadButton);
    expect(mocks.download).toHaveBeenCalledWith('folder/report.docx');
  });
  if (runtime === 'v1') {
    it('resolves previewers registered on the legacy @nocobase/plugin-file-manager registry', () => {
      mocks.lookup.mockReturnValue(undefined);
      mocks.legacyLookup.mockReturnValue({
        Previewer: (props: FilePreviewerProps) => (
          <div role="dialog" aria-label="Legacy registered preview">
            <span>{props.file.filename}</span>
          </div>
        ),
      });
      render(<Browser />);
      fireEvent.click(screen.getByText('report.pdf'));
      expect(screen.getByRole('dialog', { name: 'Legacy registered preview' })).toBeTruthy();
    });
  }
});

describe('downloadExtStorageFile', () => {
  it('downloads via authenticated fetch and Blob URL without opening a new browser tab', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:ext-download-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: new Headers({
        'content-disposition': 'attachment; filename="fallback.pdf"; filename*=UTF-8\'\'B%C3%A1o%20c%C3%A1o%20S3.pdf',
      }),
      blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await downloadExtStorageFile(
        {
          appName: 'main',
          auth: { token: 'jwt-s3-ext', role: 'storage-viewer', authenticator: 'basic', locale: 'vi-VN' },
          axios: { defaults: { baseURL: '/api' } },
        },
        17,
        'invoices/q1.pdf',
      );

      expect(openSpy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(
        '/api/extStorage:download?directoryId=17&path=invoices%2Fq1.pdf&mode=attachment',
      );
      const sentHeaders = fetchMock.mock.calls[0][1].headers as Headers;
      expect(sentHeaders.get('Authorization')).toBe('Bearer jwt-s3-ext');
      expect(sentHeaders.get('X-Role')).toBe('storage-viewer');
      expect(sentHeaders.get('X-Authenticator')).toBe('basic');
      expect(sentHeaders.get('X-App')).toBe('main');
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: originalCreateObjectURL,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: originalRevokeObjectURL,
      });
      openSpy.mockRestore();
      clickSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
