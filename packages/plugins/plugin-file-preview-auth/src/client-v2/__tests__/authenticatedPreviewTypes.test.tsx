// SPDX-License-Identifier: Apache-2.0

import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

vi.mock('@nocobase/plugin-file-manager/client-v2', () => ({
  filePreviewTypes: { add: vi.fn() },
}));

vi.mock('../AIFilePreviewAction', () => ({
  default: () => null,
}));

import { createLruBlobCache, toPdfBlob } from '../../shared/previewHelpers';
import {
  AuthXlsxInlinePreviewer,
  buildAuthenticatedDownloadUrl,
  getFileDisplayName,
  getLoadedFileBlob,
  getMimeType,
  isDocxFile,
  isImageFile,
  isPptxFile,
  resetBlobCacheForTest,
  setPreviewAppForTest,
  wrapWithAuthModalPreviewer,
} from '../authenticatedPreviewTypes';

afterEach(() => {
  cleanup();
  resetBlobCacheForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('client-v2 authenticatedPreviewTypes', () => {
  it('preserves internal authenticated API URLs instead of double-wrapping them', () => {
    expect(buildAuthenticatedDownloadUrl({ url: '/api/skillHub:download?execId=7&f=abc' }, 'inline')).toBe(
      '/api/skillHub:download?execId=7&f=abc',
    );
    expect(buildAuthenticatedDownloadUrl({ url: '/api/attachments:stream?filterByTk=12' }, 'inline')).toBe(
      '/api/attachments:stream?filterByTk=12',
    );
    expect(
      buildAuthenticatedDownloadUrl({ url: '/api/filePreviewAuth:download?id=9&collection=attachments' }, 'inline'),
    ).toBe('/api/filePreviewAuth:download?id=9&collection=attachments');
  });

  it('matches only OOXML docx/pptx files and leaves legacy doc/ppt to download fallback', () => {
    expect(isDocxFile({ filename: 'spec.docx' })).toBe(true);
    expect(isDocxFile({ filename: 'legacy.doc' })).toBe(false);
    expect(isPptxFile({ filename: 'deck.pptx' })).toBe(true);
    expect(isPptxFile({ filename: 'legacy.ppt' })).toBe(false);
  });

  it('evicts failed blob fetches so subsequent retries succeed', async () => {
    const okBlob = new Blob(['ok'], { type: 'text/plain' });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({ ok: true, blob: async () => okBlob });
    vi.stubGlobal('fetch', fetchMock);

    await expect(getLoadedFileBlob({ id: 1, url: '/uploads/a.txt', filename: 'a.txt' })).rejects.toThrow('HTTP 502');
    const blob = await getLoadedFileBlob({ id: 1, url: '/uploads/a.txt', filename: 'a.txt' });
    expect(blob).toBe(okBlob);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reuses a single fetched Blob across inline preview and attachment download in File Manager v2', async () => {
    const okBlob = new Blob(['single-fetch'], { type: 'application/pdf' });
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, blob: async () => okBlob });
    vi.stubGlobal('fetch', fetchMock);

    const file = { id: 99, url: '/uploads/single.pdf', filename: 'single.pdf', collectionName: 'attachments' };
    const previewBlob = await getLoadedFileBlob(file, 'inline');
    const downloadBlob = await getLoadedFileBlob(file, 'attachment');

    expect(previewBlob).toBe(okBlob);
    expect(downloadBlob).toBe(okBlob);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('enforces LRU size cap and clears cache on token change', async () => {
    const cache = createLruBlobCache(2);
    const loader = vi.fn(async () => new Blob(['x']));

    await cache.getOrLoad('token-a', 'k1', loader);
    await cache.getOrLoad('token-a', 'k2', loader);
    await cache.getOrLoad('token-a', 'k3', loader);
    expect(cache.size()).toBe(2);

    await cache.getOrLoad('token-b', 'k4', loader);
    expect(cache.size()).toBe(1);
  });

  it('forces application/pdf MIME type on PDF preview blobs to block same-origin HTML execution', () => {
    const htmlBlob = new Blob(['<script>alert(1)</script>'], { type: 'text/html' });
    const pdfBlob = toPdfBlob(htmlBlob);
    expect(pdfBlob.type).toBe('application/pdf');
  });

  it('renders XLSX spreadsheets as escaped React table cells without javascript: links', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Title', 'Formula'],
      ['click me', '<img src=x onerror=alert(1)>'],
    ]);
    sheet['A2'].l = { Target: 'javascript:alert(1)' };
    const workbook = { SheetNames: ['Sheet1'], Sheets: { Sheet1: sheet } };
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const blob = Object.assign(
      new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      { arrayBuffer: async () => bytes },
    );

    const { container } = render(
      <AuthXlsxInlinePreviewer
        file={{ filename: 'report.xlsx', originFileObj: blob }}
        index={0}
        list={[]}
        onDownload={vi.fn()}
      />,
    );

    expect(await screen.findByText('click me')).toBeTruthy();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders wrapped preview modals with container-relative width instead of 90vw so AI chat never pushes them down', () => {
    const DummyPreviewer = () => <div>Preview body</div>;
    const Wrapped = wrapWithAuthModalPreviewer(DummyPreviewer);

    const { rerender } = render(
      <Wrapped
        open={true}
        file={{ filename: 'report.pdf', mimetype: 'application/pdf' }}
        index={0}
        list={[]}
        onDownload={vi.fn()}
      />,
    );

    const previewDialog = screen.getByRole('dialog');
    expect(previewDialog.classList.contains('nb-auth-file-preview-modal')).toBe(true);
    expect(previewDialog.style.width).toBe('90%');
    expect(previewDialog.style.maxWidth).toBe('calc(100% - 32px)');
    expect(previewDialog.closest('.ant-modal-wrap')?.classList.contains('nb-auth-file-preview-modal-wrap')).toBe(true);

    rerender(
      <Wrapped
        open={true}
        file={{ filename: 'archive.zip', mimetype: 'application/zip' }}
        index={0}
        list={[]}
        onDownload={vi.fn()}
      />,
    );

    const compactDialog = screen.getByRole('dialog');
    expect(compactDialog.style.width).toBe('560px');
    expect(compactDialog.style.maxWidth).toBe('calc(100% - 32px)');
  });

  it('sends X-Role, X-Authenticator, X-App, and Authorization headers for External Storage and Carbone URLs and invalidates cache on role switch', async () => {
    const authState = {
      token: 'jwt-token-1',
      role: 'storage-reader',
      locale: 'vi-VN',
      authenticator: 'basic',
    };
    setPreviewAppForTest({
      name: 'subapp',
      apiClient: {
        appName: 'subapp',
        auth: authState,
        axios: { defaults: { baseURL: '/subpath/api/' } },
        getHeaders: () => ({ 'X-Custom-Tenant': 'acme' }),
      },
    });

    expect(
      buildAuthenticatedDownloadUrl(
        {
          url: '/subpath/api/extStorage:download?directoryId=17&path=folder%2Freport.pdf&mode=inline',
          type: 'file',
          filename: 'report.pdf',
          title: 'report.pdf',
          extname: '.pdf',
        },
        'inline',
      ),
    ).toBe('/subpath/api/extStorage:download?directoryId=17&path=folder%2Freport.pdf&mode=inline');

    expect(
      buildAuthenticatedDownloadUrl(
        {
          url: '/subpath/api/carboneTemplates:download/42?versionId=7',
          filename: 'invoice.docx',
          title: 'invoice',
          extname: '.docx',
        },
        'inline',
      ),
    ).toBe('/subpath/api/carboneTemplates:download/42?versionId=7');

    const blobRoleA = new Blob(['role-a-bytes'], { type: 'application/pdf' });
    const blobRoleB = new Blob(['role-b-bytes'], { type: 'application/pdf' });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, blob: async () => blobRoleA })
      .mockResolvedValueOnce({ ok: true, blob: async () => blobRoleB });
    vi.stubGlobal('fetch', fetchMock);

    const extFile = {
      directoryId: 17,
      path: 'folder/report.pdf',
      type: 'file',
      filename: 'report.pdf',
      title: 'report.pdf',
      extname: '.pdf',
      url: '/subpath/api/extStorage:download?directoryId=17&path=folder%2Freport.pdf&mode=inline',
    };

    const firstBlob = await getLoadedFileBlob(extFile, 'inline');
    expect(firstBlob).toBe(blobRoleA);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentHeaders = fetchMock.mock.calls[0][1].headers as Headers;
    expect(sentHeaders.get('Authorization')).toBe('Bearer jwt-token-1');
    expect(sentHeaders.get('X-Role')).toBe('storage-reader');
    expect(sentHeaders.get('X-Authenticator')).toBe('basic');
    expect(sentHeaders.get('X-Locale')).toBe('vi-VN');
    expect(sentHeaders.get('X-App')).toBe('subapp');
    expect(sentHeaders.get('X-Custom-Tenant')).toBe('acme');

    // Switching active role must invalidate the cached blob so restricted roles cannot read stale blobs.
    authState.role = 'restricted-member';
    const secondBlob = await getLoadedFileBlob(extFile, 'inline');
    expect(secondBlob).toBe(blobRoleB);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1][1].headers as Headers).get('X-Role')).toBe('restricted-member');
  });

  it('ignores non-MIME FileItem.type values, supports .avif images, and preserves inline Carbone blob rendering without Modal or fetch', async () => {
    expect(getMimeType({ type: 'file', filename: 'report.pdf' })).toBe('');
    expect(getMimeType({ type: 'directory', filename: 'docs' })).toBe('');
    expect(getMimeType({ mimetype: 'application/pdf; charset=utf-8' })).toBe('application/pdf');
    expect(isImageFile({ type: 'file', filename: 'hero.avif', extname: '.avif' })).toBe(true);
    expect(getFileDisplayName({ title: 'report.docx', extname: '.docx' })).toBe('report.docx');
    expect(getFileDisplayName({ title: 'invoice', extname: '.docx' })).toBe('invoice.docx');

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const carboneBlob = new Blob(['carbone-rendered'], { type: 'text/plain' });
    const InlineBody = ({ file }: { file: unknown }) => {
      const [loadedSize, setLoadedSize] = React.useState<number | null>(null);
      React.useEffect(() => {
        getLoadedFileBlob(file)
          .then((b) => setLoadedSize(b.size))
          .catch(() => setLoadedSize(-1));
      }, [file]);
      return <div data-testid="inline-carbone-body">{loadedSize}</div>;
    };
    const Wrapped = wrapWithAuthModalPreviewer(InlineBody);

    render(
      <Wrapped
        file={{
          url: 'blob:carbone-result',
          filename: 'Invoice.docx',
          name: 'Invoice.docx',
          title: 'Invoice',
          extname: '.docx',
          blob: carboneBlob,
        }}
        index={0}
        list={[]}
        onDownload={vi.fn()}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
    expect((await screen.findByTestId('inline-carbone-body')).textContent).toBe(String(carboneBlob.size));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parses NocoBase 2.2 /files/... permanent URLs and threads fileCollection into authenticated block previews and downloads', async () => {
    setPreviewAppForTest({
      name: 'main',
      apiClient: {
        appName: 'main',
        auth: { token: 'jwt-s3', role: 'admin', authenticator: 'basic' },
        axios: { defaults: { baseURL: '/api' } },
      },
      i18n: { t: (key: string) => key },
    });

    // 1) Bare permanent URL string (e.g. attachmentURL / url field) extracts collectionName and id automatically
    const bareUrlDownload = buildAuthenticatedDownloadUrl('/files/main/main/contractFiles/42.pdf?preview=1', 'inline');
    const parsedBare = new URL(bareUrlDownload, 'http://localhost');
    expect(parsedBare.pathname).toBe('/api/filePreviewAuth:download');
    expect(parsedBare.searchParams.get('id')).toBe('42');
    expect(parsedBare.searchParams.get('collectionName')).toBe('contractFiles');

    // 2) Block Previewer with fileCollection prop forwards custom collectionName to filePreviewAuth:download
    const pdfBlob = new Blob(['%PDF-1.4\nS3 private block'], { type: 'application/pdf' });
    const headers = new Headers({
      'content-type': 'application/pdf',
      'content-disposition':
        'attachment; filename="contract.pdf"; filename*=UTF-8\'\'H%E1%BB%A3p%20%C4%91%E1%BB%93ng.pdf',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers,
      blob: async () => pdfBlob,
    });
    vi.stubGlobal('fetch', fetchMock);

    const ChildViewer = ({ file }: { file: unknown }) => {
      const [status, setStatus] = React.useState('loading');
      React.useEffect(() => {
        getLoadedFileBlob(file)
          .then(() => setStatus('ready'))
          .catch(() => setStatus('error'));
      }, [file]);
      return <div data-testid="s3-block-viewer">{status}</div>;
    };
    const Wrapped = wrapWithAuthModalPreviewer(ChildViewer);

    render(
      <Wrapped
        open={true}
        file={{
          id: 77,
          title: 'Hợp đồng S3',
          extname: '.pdf',
          mimetype: 'application/pdf',
          url: '/files/main/main/s3Contracts/77.pdf',
          preview: '/files/main/main/s3Contracts/77.pdf?preview=1',
        }}
        fileCollection={{ dataSourceKey: 'main', collectionName: 's3Contracts' }}
        index={0}
        list={[]}
        onDownload={vi.fn()}
      />,
    );

    expect((await screen.findByTestId('s3-block-viewer')).textContent).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(fetchMock.mock.calls[0][0] as string, 'http://localhost');
    expect(requestedUrl.pathname).toBe('/api/filePreviewAuth:download');
    expect(requestedUrl.searchParams.get('id')).toBe('77');
    expect(requestedUrl.searchParams.get('collectionName')).toBe('s3Contracts');
    expect((fetchMock.mock.calls[0][1].headers as Headers).get('Authorization')).toBe('Bearer jwt-s3');
  });
});
