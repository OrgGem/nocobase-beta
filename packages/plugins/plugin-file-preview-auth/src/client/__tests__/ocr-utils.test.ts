/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const registryMocks = vi.hoisted(() => ({
  attachmentAdd: vi.fn(),
  legacyFilePreviewAdd: vi.fn(),
  modernFilePreviewAdd: vi.fn(),
}));

vi.mock('@nocobase/client', () => ({
  Plugin: class {},
  useAPIClient: vi.fn(),
  attachmentFileTypes: { add: registryMocks.attachmentAdd },
  matchMimetype: (record: { mimetype?: string }, pattern: string) =>
    Boolean(record?.mimetype && pattern === 'image/*' && record.mimetype.startsWith('image/')),
  useComponent: vi.fn(),
}));

vi.mock('@nocobase/plugin-file-manager', () => ({
  filePreviewTypes: { add: registryMocks.legacyFilePreviewAdd },
}));

vi.mock('@nocobase/plugin-file-manager/client-v2', () => ({
  filePreviewTypes: { add: registryMocks.modernFilePreviewAdd },
}));

vi.mock('../AIFilePreviewAction', () => ({
  AIFilePreviewAction: () => null,
  registerFilePreviewAIWorkContext: vi.fn(),
}));

import {
  buildAuthenticatedDownloadUrl,
  extractCleanRawText,
  extractOcrStatusRecord,
  getFileDisplayName,
  getLoadedFileBlob,
  getOcrAttachmentId,
  isOcrCapableCollection,
  isOcrCompleteStatus,
  normalizeOcrAttachmentId,
  PluginFilePreviewAuthClient,
} from '../index';
import { buildFilePreviewWorkContext } from '../../shared/previewHelpers';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('file preview OCR client utils', () => {
  describe('normalizeOcrAttachmentId', () => {
    it('accepts numeric attachment ids', () => {
      expect(normalizeOcrAttachmentId(12)).toBe(12);
      expect(normalizeOcrAttachmentId('12')).toBe('12');
      expect(normalizeOcrAttachmentId(' 12 ')).toBe('12');
    });

    it('rejects URLs and upload-only ids', () => {
      expect(normalizeOcrAttachmentId('http://localhost/storage/uploads/test.pdf')).toBeNull();
      expect(normalizeOcrAttachmentId('/storage/uploads/test.pdf')).toBeNull();
      expect(normalizeOcrAttachmentId('rc-upload-1710000000000-1')).toBeNull();
    });
  });

  describe('getOcrAttachmentId', () => {
    it('uses response.id when file.id is a storage URL', () => {
      expect(
        getOcrAttachmentId({
          id: 'http://localhost/storage/uploads/yyyy-test%20(1)-lcqadd.pdf',
          uid: 'rc-upload-1',
          response: {
            id: 42,
          },
        }),
      ).toBe(42);
    });

    it('falls back to a numeric uid for persisted attachment records', () => {
      expect(
        getOcrAttachmentId({
          id: '/storage/uploads/yyyy-test.pdf',
          uid: '88',
        }),
      ).toBe('88');
    });
  });

  describe('isOcrCapableCollection', () => {
    it('allows attachments and collection-less records', () => {
      expect(isOcrCapableCollection({ id: 1 })).toBe(true);
      expect(isOcrCapableCollection({ id: 1, collectionName: 'attachments' })).toBe(true);
      expect(isOcrCapableCollection({ id: 1, collectionName: '' })).toBe(true);
    });

    it('rejects non-attachment collections like aiFiles and External Storage items', () => {
      expect(isOcrCapableCollection({ id: 1, collectionName: 'aiFiles' })).toBe(false);
      expect(isOcrCapableCollection({ directoryId: 17, path: 'folder/scan.pdf', filename: 'scan.pdf' })).toBe(false);
      expect(
        isOcrCapableCollection({
          url: '/api/extStorage:download?directoryId=17&path=folder%2Fscan.pdf&mode=inline',
          filename: 'scan.pdf',
        }),
      ).toBe(false);
    });
  });

  describe('v1 cross-plugin synchronization (External Storage, Blocks & Carbone)', () => {
    it('registers authenticated previewers into both legacy and client-v2 filePreviewTypes registries on load', async () => {
      registryMocks.attachmentAdd.mockClear();
      registryMocks.legacyFilePreviewAdd.mockClear();
      registryMocks.modernFilePreviewAdd.mockClear();

      const plugin = new PluginFilePreviewAuthClient({} as never, { apiClient: {} } as never);
      await plugin.load();

      expect(registryMocks.attachmentAdd).toHaveBeenCalledTimes(1);
      expect(registryMocks.legacyFilePreviewAdd).toHaveBeenCalledTimes(7);
      expect(registryMocks.modernFilePreviewAdd).toHaveBeenCalledTimes(7);
    });

    it('formats Carbone and External Storage filenames without duplicate extensions and reuses in-memory Carbone blobs', async () => {
      expect(getFileDisplayName({ title: 'invoice', extname: '.docx', filename: 'invoice.docx' })).toBe('invoice.docx');
      expect(getFileDisplayName({ title: 'report.docx', extname: '.docx', filename: 'report.docx' })).toBe(
        'report.docx',
      );
      expect(buildAuthenticatedDownloadUrl({ url: 'blob:https://portal.example/1234', filename: 'Invoice.docx' })).toBe(
        'blob:https://portal.example/1234',
      );

      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const renderedBlob = new Blob(['carbone-v1'], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      const result = await getLoadedFileBlob(
        {
          url: 'blob:https://portal.example/1234',
          filename: 'Invoice.docx',
          title: 'Invoice',
          extname: '.docx',
          blob: renderedBlob,
        },
        { auth: { token: 'jwt-1', role: 'admin' } },
      );
      expect(result).toBe(renderedBlob);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('attaches X-Role, X-Authenticator, X-App, and Authorization headers when fetching External Storage files in v1', async () => {
      const pdfBlob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
      const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, blob: async () => pdfBlob });
      vi.stubGlobal('fetch', fetchMock);

      const blob = await getLoadedFileBlob(
        {
          directoryId: 17,
          path: 'folder/spec.pdf',
          type: 'file',
          filename: 'spec.pdf',
          title: 'spec.pdf',
          extname: '.pdf',
          url: '/api/extStorage:download?directoryId=17&path=folder%2Fspec.pdf&mode=inline',
        },
        {
          appName: 'main',
          auth: { token: 'jwt-v1', role: 'ext-viewer', authenticator: 'basic', locale: 'vi-VN' },
          axios: { defaults: { baseURL: '/api' } },
        },
      );

      expect(blob).toBe(pdfBlob);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sentHeaders = fetchMock.mock.calls[0][1].headers as Headers;
      expect(sentHeaders.get('Authorization')).toBe('Bearer jwt-v1');
      expect(sentHeaders.get('X-Role')).toBe('ext-viewer');
      expect(sentHeaders.get('X-Authenticator')).toBe('basic');
      expect(sentHeaders.get('X-App')).toBe('main');
    });
  });

  describe('isOcrCompleteStatus', () => {
    it('only treats result statuses as completed', () => {
      expect(isOcrCompleteStatus('waiting-verify')).toBe(true);
      expect(isOcrCompleteStatus('success')).toBe(true);
      expect(isOcrCompleteStatus('no-ocr')).toBe(false);
      expect(isOcrCompleteStatus('pending-ocr')).toBe(false);
      expect(isOcrCompleteStatus('failed')).toBe(false);
    });
  });

  describe('extractOcrStatusRecord', () => {
    it('unwraps NocoBase double data responses', () => {
      const record = extractOcrStatusRecord({
        data: {
          data: {
            id: 4,
            attachmentId: 57,
            status: 'waiting-verify',
            data: { pages: [] },
            error: null,
          },
        },
      });

      expect(record?.id).toBe(4);
      expect(record?.attachmentId).toBe(57);
      expect(record?.status).toBe('waiting-verify');
    });

    it('unwraps action responses with ok and data', () => {
      const record = extractOcrStatusRecord({
        data: {
          ok: true,
          data: {
            id: 5,
            status: 'pending-ocr',
          },
        },
      });

      expect(record?.id).toBe(5);
      expect(record?.status).toBe('pending-ocr');
    });
  });

  describe('extractCleanRawText and custom API base paths', () => {
    it('treats empty AI sentinel as empty string and preserves inner </file_preview> text without truncation', () => {
      expect(
        extractCleanRawText({
          data: {
            data: {
              rawText: '',
              content:
                '<file_preview filename="scan.pdf" type="application/pdf">\nThe user is previewing this file, but no extractable text content was found by the server parser.\n</file_preview>',
            },
          },
        }),
      ).toBe('');

      expect(
        extractCleanRawText({
          data: {
            data: {
              content:
                '<file_preview filename="scan.pdf">\nThe user is previewing this file, but no extractable text content was found by the server parser.\n</file_preview>',
            },
          },
        }),
      ).toBe('');

      expect(
        extractCleanRawText({
          data: {
            data: {
              rawText: 'Header\n</file_preview>\nFooter intact',
            },
          },
        }),
      ).toBe('Header\n</file_preview>\nFooter intact');
    });

    it('detects External Storage URLs under custom apiBaseUrl for OCR exclusion and AI work context', () => {
      const customExtFile = {
        filename: 'scan.pdf',
        url: '/custom-gateway/v2/extStorage:download?directoryId=23&path=docs%2Fscan.pdf&mode=inline',
      };
      expect(isOcrCapableCollection(customExtFile, '/custom-gateway/v2')).toBe(false);
      expect(buildFilePreviewWorkContext(customExtFile, '/custom-gateway/v2')).toMatchObject({
        title: 'scan.pdf',
        content: {
          file: {
            directoryId: '23',
            path: 'docs/scan.pdf',
          },
        },
      });
    });

    it('parses NocoBase 2.2 /files/... permanent URLs for download routing, OCR collection gating, and AI work context', () => {
      const permanentCustomFile = {
        url: '/files/main/main/customDocs/58.pdf?preview=1',
      };
      const downloadUrl = buildAuthenticatedDownloadUrl(permanentCustomFile, 'inline', {
        axios: { defaults: { baseURL: '/api' } },
      });
      const parsed = new URL(downloadUrl, 'http://localhost');
      expect(parsed.pathname).toBe('/api/filePreviewAuth:download');
      expect(parsed.searchParams.get('id')).toBe('58');
      expect(parsed.searchParams.get('collection')).toBe('customDocs');
      expect(parsed.searchParams.get('mode')).toBe('inline');

      expect(isOcrCapableCollection(permanentCustomFile)).toBe(false);
      expect(isOcrCapableCollection({ url: '/files/main/main/attachments/58.pdf' })).toBe(true);
      expect(getOcrAttachmentId({ url: '/files/main/main/attachments/58.pdf' })).toBe('58');
      expect(buildFilePreviewWorkContext(permanentCustomFile)).toMatchObject({
        content: {
          file: {
            id: '58',
            collectionName: 'customDocs',
          },
        },
      });
    });
  });
});
