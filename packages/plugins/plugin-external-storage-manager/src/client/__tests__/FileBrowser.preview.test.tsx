// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilePreviewerProps } from '@nocobase/plugin-file-manager/client-v2';

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  legacyLookup: vi.fn(),
  download: vi.fn(),
}));
vi.mock('@nocobase/plugin-file-manager', () => ({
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
const directory = { id: 17, name: 'Documents', allowedActions: ['view', 'download'] };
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe.each([
  ['v1', LegacyBrowser],
  ['v2', ModernBrowser],
] as const)('%s external file preview', (runtime, Browser) => {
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
  it('keeps a download fallback when no previewer is registered', () => {
    mocks.legacyLookup.mockReturnValue(undefined);
    mocks.lookup.mockReturnValue(undefined);
    render(<Browser />);
    fireEvent.click(screen.getByText('report.docx'));
    expect(screen.getByText('Preview not available for this file type')).toBeTruthy();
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
