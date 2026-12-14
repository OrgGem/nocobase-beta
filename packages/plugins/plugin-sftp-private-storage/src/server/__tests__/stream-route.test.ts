// SPDX-License-Identifier: Apache-2.0

import { Readable } from 'node:stream';
import { PluginFileManagerServer } from '@nocobase/plugin-file-manager';
import { createMockServer } from '@nocobase/test';
import { expect, it, vi } from 'vitest';
import { PluginSftpPrivateStorageServer } from '../plugin';
import SftpPrivateStorage from '../storages/sftp-private';

it('serves the generated SFTP URL when File Manager defines attachments before the storage plugin loads', async () => {
  const app = await createMockServer({
    acl: true,
    resourcer: { prefix: '/api' },
    plugins: [
      'field-sort',
      'users',
      'auth',
      'file-manager',
      'error-handler',
      'acl',
      'data-source-main',
      'data-source-manager',
      [PluginSftpPrivateStorageServer, { name: 'plugin-sftp-private-storage' }],
    ],
  });
  const stream = vi.spyOn(SftpPrivateStorage.prototype, 'getFileStream').mockResolvedValue({
    stream: Readable.from(['SFTP file contents']),
    contentType: 'text/plain',
  });
  try {
    const storage = await app.db.getRepository('storages').create({
      values: { name: 'test-sftp', type: 'sftp-private', title: 'SFTP test' },
    });
    const file = await app.db.getRepository('attachments').create({
      values: { storageId: storage.id, filename: 'sample.txt', mimetype: 'text/plain', extname: '.txt' },
    });
    const manager = app.pm.get<PluginFileManagerServer>(PluginFileManagerServer);
    const url = await manager.getFileURL(file);
    const admin = await app.db
      .getRepository('users')
      .findOne({ filter: { email: process.env.INIT_ROOT_EMAIL || 'admin@nocobase.com' } });
    const agent = await app.agent().login(admin, 'root');
    const response = await agent.get(url);
    expect(response.status).toBe(200);
    expect(response.text).toBe('SFTP file contents');
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.headers['x-content-type-options']).toBe('nosniff');

    // Active content (HTML/SVG) requested inline must be downgraded to attachment with CSP sandbox.
    const htmlFile = await app.db.getRepository('attachments').create({
      values: { storageId: storage.id, filename: 'xss.html', mimetype: 'text/html', extname: '.html' },
    });
    stream.mockResolvedValueOnce({
      stream: Readable.from(['<script>alert(1)</script>']),
      contentType: 'text/html',
    });
    const htmlRes = await agent.get(`/api/attachments:sftpStream?filterByTk=${htmlFile.id}&mode=inline`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers['content-disposition']).toMatch(/^attachment;/);
    expect(htmlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(htmlRes.headers['content-security-policy']).toBe('sandbox');

    // Safe image requested inline keeps inline disposition while setting nosniff.
    const pngFile = await app.db.getRepository('attachments').create({
      values: { storageId: storage.id, filename: 'photo.png', mimetype: 'image/png', extname: '.png' },
    });
    stream.mockResolvedValueOnce({
      stream: Readable.from(['PNGDATA']),
      contentType: 'image/png',
    });
    const pngRes = await agent.get(`/api/attachments:sftpStream?filterByTk=${pngFile.id}&mode=inline`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers['content-disposition']).toMatch(/^inline;/);
    expect(pngRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pngRes.headers['content-security-policy']).toBeUndefined();
  } finally {
    stream.mockRestore();
    await app.destroy();
  }
});
