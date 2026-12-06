/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

﻿import { getPrivateS3StreamUrl } from '../storages/get-file-url';
import { assertStreamAuthenticated } from '../stream-auth';
import { S3Adapter } from '../adapters/s3-adapter';

interface ListRequest {
  Bucket: string;
  Prefix: string;
  Delimiter: string;
  MaxKeys: number;
  ContinuationToken?: string;
}

class ListObjectsV2Command {
  constructor(public readonly input: ListRequest) {}
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

describe('S3PrivateStorage', () => {
  it('builds stream urls for aiFiles records', () => {
    const file = {
      id: 7,
      constructor: {
        name: 'aiFiles',
      },
    };

    expect(getPrivateS3StreamUrl(file, true)).toBe(
      '/api/attachments:stream?filterByTk=7&mode=inline&collection=aiFiles',
    );
  });

  it('falls back to attachments for generic records', () => {
    const file = { id: 8 };

    expect(getPrivateS3StreamUrl(file, false)).toBe(
      '/api/attachments:stream?filterByTk=8&mode=attachment&collection=attachments',
    );
  });

  it('preserves plain-object custom file collection names and download flag', () => {
    const file = { id: 15, collectionName: 'contractFiles' };
    expect(getPrivateS3StreamUrl(file, true)).toBe(
      '/api/attachments:stream?filterByTk=15&mode=inline&collection=contractFiles',
    );
    expect(getPrivateS3StreamUrl(file, true, { download: true })).toBe(
      '/api/attachments:stream?filterByTk=15&mode=attachment&collection=contractFiles',
    );
  });

  it('rejects stream requests before storage access when bearer auth has not populated currentUser', () => {
    const ctx = {
      state: {},
      throw(status: number, message: string) {
        throw new HttpError(status, message);
      },
    };

    expect(() => assertStreamAuthenticated(ctx)).toThrow(
      expect.objectContaining({
        status: 401,
        message: 'Unauthenticated',
      }),
    );
  });

  it('allows stream requests after auth middleware has populated currentUser', () => {
    const ctx = {
      state: {
        currentUser: {
          id: 1,
        },
      },
      throw(status: number, message: string) {
        throw new HttpError(status, message);
      },
    };

    expect(assertStreamAuthenticated(ctx)).toBe(true);
  });

  it('translates offset pagination into S3 continuation requests', async () => {
    const commands: ListObjectsV2Command[] = [];
    const responses = [
      {
        Contents: [
          { Key: 'a.txt', Size: 1 },
          { Key: 'b.txt', Size: 2 },
        ],
        IsTruncated: true,
        NextContinuationToken: 'after-b',
      },
      {
        Contents: [
          { Key: 'c.txt', Size: 3 },
          { Key: 'd.txt', Size: 4 },
        ],
        IsTruncated: true,
        NextContinuationToken: 'after-d',
      },
    ];
    const client = {
      send: async (command: ListObjectsV2Command) => {
        commands.push(command);
        const response = responses.shift();
        if (!response) {
          throw new Error('Unexpected S3 list request');
        }
        return response;
      },
    };
    const adapter = new S3Adapter({
      client,
      bucket: 'private-bucket',
      sdk: { ListObjectsV2Command },
    });

    const result = await adapter.list('/', { offset: 2, limit: 2 });

    expect(Array.isArray(result)).toBe(false);
    if (Array.isArray(result)) {
      throw new Error('Expected an S3 ListResult');
    }

    expect(result.entries.map((entry) => entry.name)).toEqual(['c.txt', 'd.txt']);
    expect(result.nextContinuationToken).toBe('after-d');
    expect(result.hasMore).toBe(true);
    expect(commands.map((command) => command.input)).toEqual([
      {
        Bucket: 'private-bucket',
        Prefix: '',
        Delimiter: '/',
        MaxKeys: 2,
        ContinuationToken: undefined,
      },
      {
        Bucket: 'private-bucket',
        Prefix: '',
        Delimiter: '/',
        MaxKeys: 2,
        ContinuationToken: 'after-b',
      },
    ]);
  });
});

describe('S3PrivateStorage _removeFile', () => {
  it('deletes the object and calls back without error', async () => {
    const { default: S3PrivateStorage } = await import('../storages/s3-private');
    const sent: any[] = [];
    const storage = {
      options: { bucket: 'test-bucket' },
    } as any;

    // @ts-ignore - we only need make() behavior with a stubbed client
    const instance = new S3PrivateStorage(storage);
    // Replace the client with a mock that records DeleteObjectCommand sends
    (instance as any).client = {
      send: async (command: any) => {
        sent.push(command);
        return {};
      },
    };

    const engine = instance.make();
    const file = { key: 'dir/file.txt' };

    await new Promise<void>((resolve, reject) => {
      engine._removeFile({} as any, file, (err: any) => {
        if (err) reject(err);
        else resolve();
      });
    });

    expect(sent.length).toBe(1);
    expect(sent[0].constructor.name).toBe('DeleteObjectCommand');
    expect(sent[0].input).toEqual({ Bucket: 'test-bucket', Key: 'dir/file.txt' });
  });

  it('calls back with error when delete fails', async () => {
    const { default: S3PrivateStorage } = await import('../storages/s3-private');
    const storage = {
      options: { bucket: 'test-bucket' },
    } as any;

    // @ts-ignore
    const instance = new S3PrivateStorage(storage);
    (instance as any).client = {
      send: async () => {
        throw new Error('boom');
      },
    };

    const engine = instance.make();
    const file = { key: 'dir/file.txt' };

    const err = await new Promise<any>((resolve) => {
      engine._removeFile({} as any, file, (e: any) => resolve(e));
    });

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('boom');
  });
});
describe('S3PrivateStorage delete()', () => {
  it('batches records into a single DeleteObjectsCommand', async () => {
    const { default: S3PrivateStorage } = await import('../storages/s3-private');
    const sent: any[] = [];
    const storage = {
      options: { bucket: 'test-bucket' },
    } as any;

    // @ts-ignore
    const instance = new S3PrivateStorage(storage);
    (instance as any).client = {
      send: async (command: any) => {
        sent.push(command);
        return { Deleted: command.input.Delete.Objects };
      },
    };

    const records = [{ key: 'a.txt' }, { key: 'b.txt' }, { key: 'c.txt' }] as any;

    const [deletedCount, remaining] = await instance.delete(records);

    expect(sent.length).toBe(1);
    expect(sent[0].constructor.name).toBe('DeleteObjectsCommand');
    expect(sent[0].input.Delete.Objects).toEqual([{ Key: 'a.txt' }, { Key: 'b.txt' }, { Key: 'c.txt' }]);
    expect(sent[0].input.Delete.Quiet).toBe(true);
    expect(deletedCount).toBe(3);
    expect(remaining).toEqual([]);
  });

  it('chunks batches of more than 1000 keys', async () => {
    const { default: S3PrivateStorage } = await import('../storages/s3-private');
    const sent: any[] = [];
    const storage = {
      options: { bucket: 'test-bucket' },
    } as any;

    // @ts-ignore
    const instance = new S3PrivateStorage(storage);
    (instance as any).client = {
      send: async (command: any) => {
        sent.push(command);
        return { Deleted: command.input.Delete.Objects };
      },
    };

    const records = Array.from({ length: 2500 }, (_, i) => ({ key: `f${i}.txt` })) as any;
    const [deletedCount] = await instance.delete(records);

    expect(sent.length).toBe(3); // 1000 + 1000 + 500
    expect(deletedCount).toBe(2500);
  });

  it('throws when S3 reports delete errors', async () => {
    const { default: S3PrivateStorage } = await import('../storages/s3-private');
    const storage = {
      options: { bucket: 'test-bucket' },
    } as any;

    // @ts-ignore
    const instance = new S3PrivateStorage(storage);
    (instance as any).client = {
      send: async () => ({ Errors: [{ Key: 'a.txt', Code: 'AccessDenied' }] }),
    };

    await expect(instance.delete([{ key: 'a.txt' }] as any)).rejects.toThrow('Failed to delete 1 object');
  });
});

describe('S3Adapter list() offset with directory markers', () => {
  it('does not drift when a page contains a directory placeholder object', async () => {
    const { S3Adapter } = await import('../adapters/s3-adapter');
    const commands: any[] = [];
    const responses = [
      // Page 1: dir placeholder (Key === prefix) + 1 file + 1 dir prefix
      {
        Contents: [
          { Key: 'docs/', Size: 0 },
          { Key: 'docs/a.txt', Size: 1 },
        ],
        CommonPrefixes: [{ Prefix: 'docs/sub/' }],
        IsTruncated: true,
        NextContinuationToken: 'after-page-1',
      },
      // Page 2: the rest
      {
        Contents: [
          { Key: 'docs/b.txt', Size: 2 },
          { Key: 'docs/c.txt', Size: 3 },
        ],
        CommonPrefixes: [],
        IsTruncated: false,
        NextContinuationToken: undefined,
      },
    ];
    const client = {
      send: async (command: any) => {
        commands.push(command);
        const response = responses.shift();
        if (!response) throw new Error('Unexpected S3 list request');
        return response;
      },
    };
    const adapter = new S3Adapter({
      client,
      bucket: 'bucket',
      sdk: {
        ListObjectsV2Command: class {
          constructor(public input: any) {}
        },
      },
    });

    const result = await adapter.list('/docs/', { offset: 1, limit: 2 });

    // Page 1 walked past rawCount = 2 Contents + 1 CommonPrefix = 3 entries,
    // which is >= offset 1, so page 1 is consumed entirely and page 2 is used.
    expect(Array.isArray(result)).toBe(false);
    if (!Array.isArray(result)) {
      // Page 2 entries: b.txt, c.txt (dir placeholder docs/ was filtered by toFileEntries)
      expect(result.entries.map((e) => e.name)).toEqual(['b.txt', 'c.txt']);
    }
    expect(commands.length).toBe(2);
  });
});

describe('S3 stream Upload', () => {
  it('uses PutObjectCommand directly for streams smaller than 5 MiB', async () => {
    const { Readable } = await import('stream');
    const { Upload } = await import('../s3-stream-upload');
    const commands: Array<{ constructor: { name: string }; input: Record<string, unknown> }> = [];
    const client = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        commands.push(command);
        return { ETag: '"etag-single"' };
      },
    };

    const upload = new Upload({
      client,
      params: {
        Bucket: 'private-bucket',
        Key: 'small.pdf',
        Body: Readable.from([Buffer.from('%PDF-1.4\n'), Buffer.from('body')]),
        ContentType: 'application/pdf',
        ACL: 'private',
      },
    });
    const res = await upload.done();
    expect(res.ETag).toBe('"etag-single"');
    expect(commands).toHaveLength(1);
    expect(commands[0].constructor.name).toBe('PutObjectCommand');
    expect(commands[0].input.ContentLength).toBe(13);
  });

  it('uses multipart upload for streams >= 5 MiB and aborts on part failure', async () => {
    const { Readable } = await import('stream');
    const { Upload } = await import('../s3-stream-upload');
    const partChunk = Buffer.alloc(5 * 1024 * 1024, 0x41);
    const tailChunk = Buffer.from('tail');

    const okCommands: string[] = [];
    const okClient = {
      send: async (command: { constructor: { name: string } }) => {
        const name = command.constructor.name;
        okCommands.push(name);
        if (name === 'CreateMultipartUploadCommand') return { UploadId: 'mp-1' };
        if (name === 'UploadPartCommand') return { ETag: `"part-${okCommands.length}"` };
        return { ETag: '"etag-complete"' };
      },
    };

    const okRes = await new Upload({
      client: okClient,
      params: {
        Bucket: 'private-bucket',
        Key: 'large.bin',
        Body: Readable.from([partChunk, tailChunk]),
      },
    }).done();
    expect(okRes.ETag).toBe('"etag-complete"');
    expect(okCommands).toEqual([
      'CreateMultipartUploadCommand',
      'UploadPartCommand',
      'UploadPartCommand',
      'CompleteMultipartUploadCommand',
    ]);

    const failCommands: string[] = [];
    const failClient = {
      send: async (command: { constructor: { name: string } }) => {
        const name = command.constructor.name;
        failCommands.push(name);
        if (name === 'CreateMultipartUploadCommand') return { UploadId: 'mp-fail' };
        if (name === 'UploadPartCommand') throw new Error('network drop');
        return {};
      },
    };

    await expect(
      new Upload({
        client: failClient,
        params: {
          Bucket: 'private-bucket',
          Key: 'broken.bin',
          Body: Readable.from([partChunk, tailChunk]),
        },
        leavePartsOnError: false,
      }).done(),
    ).rejects.toThrow('network drop');
    expect(failCommands).toEqual(['CreateMultipartUploadCommand', 'UploadPartCommand', 'AbortMultipartUploadCommand']);
  });
});
