/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createFilePreviewWorkContext } from '../filePreviewContext';

describe('V2 file preview work context', () => {
  it('preserves exact attachment identifiers and normalizes storage metadata for the server parser', () => {
    const context = createFilePreviewWorkContext({
      id: '9007199254740993',
      name: 'report.pdf',
      url: '/uploads/report.pdf',
      storage: { id: 2, type: 'sftp-private', name: 'private-documents' },
    });
    expect(context.type).toBe('file-preview');
    expect(context.uid).toBe('file-preview:9007199254740993');
    expect(context.title).toBe('report.pdf');
    expect(context.content).toMatchObject({
      source: 'plugin-file-preview-auth',
      file: {
        id: '9007199254740993',
        filename: 'report.pdf',
        storageId: 2,
        storageType: 'sftp-private',
        storageName: 'private-documents',
      },
    });
  });

  it('preserves explicit storage fields and tolerates incomplete preview records', () => {
    expect(
      createFilePreviewWorkContext({ title: 'report', extname: '.docx', storageId: 0, storage: { id: 2 } }),
    ).toMatchObject({ title: 'report.docx', content: { file: { storageId: 0 } } });
    expect(createFilePreviewWorkContext(null)).toMatchObject({ uid: 'file-preview:file', title: 'file' });
  });

  it('extracts directoryId and path for External Storage files without duplicating file extensions', () => {
    const context = createFilePreviewWorkContext({
      name: 'report.docx',
      filename: 'report.docx',
      title: 'report.docx',
      extname: '.docx',
      type: 'file',
      url: '/api/extStorage:download?directoryId=17&path=folder%2Freport.docx&mode=inline',
    });
    expect(context.title).toBe('report.docx');
    expect(context.content).toMatchObject({
      source: 'plugin-file-preview-auth',
      file: {
        directoryId: '17',
        path: 'folder/report.docx',
        filename: 'report.docx',
      },
    });
  });
});
