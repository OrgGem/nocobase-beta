// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { RcloneRcClient } from '../services/rclone-rc-client';

const activeServers: http.Server[] = [];

async function startMockRcd(
  handler: (path: string, body: Record<string, unknown>) => { status?: number; body?: unknown },
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) body = JSON.parse(raw) as Record<string, unknown>;
      const result = handler(String(req.url), body);
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  activeServers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('Rclone remote filesystem metadata', () => {
  it('recognizes a directly configured environment cloud remote from modern structured RC metadata', async () => {
    const listRemoteRequests: Record<string, unknown>[] = [];
    const baseUrl = await startMockRcd((path, body) => {
      if (path === '/config/listremotes') {
        listRemoteRequests.push(body);
        return {
          body: {
            remotes: [{ name: 's3', type: 's3', source: 'environment', description: 'Environment configured S3' }],
          },
        };
      }
      if (path === '/config/dump') return { body: {} };
      if (path === '/operations/fsinfo') {
        return {
          body: {
            Name: 's3',
            Root: '',
            String: 'S3 bucket',
            Features: { About: true, IsLocal: false, BucketBased: true },
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });
    const remotes = await client.inspectRemotes();

    expect(listRemoteRequests).toContainEqual({ long: true });
    expect(remotes).toContainEqual(
      expect.objectContaining({
        name: 's3',
        type: 's3',
        envDefined: true,
        isLocal: false,
        locality: 'remote',
        bucketBased: true,
      }),
    );
    expect(await client.isFsLocal('s3:archive')).toBe(false);
  });

  it('keeps the names-only listremotes contract working on older daemon versions', async () => {
    const baseUrl = await startMockRcd((path) => {
      if (path === '/config/listremotes') return { body: { remotes: ['legacy-s3'] } };
      if (path === '/config/dump') return { body: { 'legacy-s3': { type: 's3' } } };
      if (path === '/operations/fsinfo') {
        return {
          body: { Name: 's3', Root: 'bucket', String: 'S3 bucket', Features: { IsLocal: false, BucketBased: true } },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });
    const remotes = await client.inspectRemotes();

    expect(remotes).toContainEqual(
      expect.objectContaining({ name: 'legacy-s3', type: 's3', isLocal: false, locality: 'remote' }),
    );
    expect(await client.isFsLocal('legacy-s3:bucket/file.txt')).toBe(false);
  });

  it('recognizes an environment cloud backend from names-only RC output and its direct fsinfo identity', async () => {
    const commandRequests: Record<string, unknown>[] = [];
    const baseUrl = await startMockRcd((path, body) => {
      if (path === '/config/listremotes') return { body: { remotes: ['env-s3'] } };
      if (path === '/config/dump') return { body: {} };
      if (path === '/core/command') {
        commandRequests.push(body);
        return {
          body: {
            result: JSON.stringify([{ name: 'env-s3', type: 's3', source: 'environment' }]),
          },
        };
      }
      if (path === '/operations/fsinfo') {
        return {
          body: {
            Name: 'env-s3',
            Root: '',
            String: 'S3 bucket',
            Features: { About: true, IsLocal: false, BucketBased: true },
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });
    const remotes = await client.inspectRemotes();

    expect(commandRequests).toContainEqual({
      command: 'listremotes',
      arg: ['--json', '--source', 'environment'],
    });
    expect(remotes).toContainEqual(
      expect.objectContaining({
        name: 'env-s3',
        type: 's3',
        envDefined: true,
        isLocal: false,
        locality: 'remote',
        bucketBased: true,
      }),
    );
    expect(await client.isFsLocal('env-s3:archive')).toBe(false);
  });

  it('keeps an environment wrapper remote fail-closed even when fsinfo reports IsLocal=false', async () => {
    const baseUrl = await startMockRcd((path) => {
      if (path === '/config/listremotes') {
        return {
          body: {
            remotes: [{ name: 'env-alias', type: 'alias', source: 'environment', description: 'Aliased remote' }],
          },
        };
      }
      if (path === '/config/dump') return { body: {} };
      if (path === '/operations/fsinfo') {
        return {
          body: {
            Name: 's3',
            Root: '',
            String: 'S3 bucket',
            Features: { About: true, IsLocal: false, BucketBased: true },
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });

    expect(await client.classifyFsLocality('env-alias:archive')).toBe('unknown');
    await expect(client.isFsLocal('env-alias:archive')).rejects.toMatchObject({ status: 502 });
  });

  it('refreshes authoritative authorization metadata while allowing presentation summaries to stay cached', async () => {
    let currentIsLocal = false;
    let fsInfoRequests = 0;
    const baseUrl = await startMockRcd((path) => {
      if (path === '/config/listremotes') return { body: { remotes: ['cloud'] } };
      if (path === '/config/dump') return { body: { cloud: { type: 's3' } } };
      if (path === '/operations/fsinfo') {
        fsInfoRequests += 1;
        return {
          body: {
            Name: 'cloud',
            Root: 'bucket',
            String: currentIsLocal ? 'Local Disk' : 'S3 bucket',
            Features: { About: true, IsLocal: currentIsLocal, BucketBased: !currentIsLocal },
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });
    const displayBefore = await client.inspectRemotes();
    expect(displayBefore[0]?.isLocal).toBe(false);

    currentIsLocal = true;
    await expect(client.isFsLocal('cloud:bucket')).resolves.toBe(true);
    expect(await client.classifyFsLocality('cloud:bucket')).toBe('local');

    const cachedDisplay = await client.inspectRemotes();
    expect(cachedDisplay[0]?.isLocal).toBe(false);
    expect(fsInfoRequests).toBe(3);
  });

  it('fails closed when filesystem metadata is unknown or a wrapper target cannot be resolved', async () => {
    const baseUrl = await startMockRcd((path) => {
      if (path === '/config/listremotes') {
        return {
          body: {
            remotes: [
              { name: 'mystery', type: '', source: 'env', description: '' },
              { name: 'broken-crypt', type: 'crypt', source: 'config', description: '' },
            ],
          },
        };
      }
      if (path === '/config/dump') {
        return { body: { 'broken-crypt': { type: 'crypt', remote: 'missing-upstream:bucket' } } };
      }
      if (path === '/operations/fsinfo') return { status: 502, body: { error: 'metadata unavailable' } };
      return { status: 404, body: { error: 'not found' } };
    });

    const client = new RcloneRcClient({ baseUrl, authType: 'none' });

    expect(await client.classifyFsLocality('mystery:bucket')).toBe('unknown');
    await expect(client.isFsLocal('mystery:bucket')).rejects.toMatchObject({ status: 502 });
    expect(await client.classifyFsLocality('broken-crypt:')).toBe('unknown');
    await expect(client.isFsLocal('broken-crypt:')).rejects.toMatchObject({ status: 502 });
  });
});
