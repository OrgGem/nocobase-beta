// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { S3Adapter } from '../adapters/s3-adapter';

class Command {
  constructor(public readonly input: unknown) {}
}

const SDK = {
  ListObjectsV2Command: class extends Command {},
};

describe('S3Adapter recursive search', () => {
  it('lists without a delimiter so nested files and directories are reachable', async () => {
    const commands: any[] = [];
    const client = {
      send: async (command: any) => {
        commands.push(command.input);
        return {
          Contents: [
            { Key: 'docs/a.txt', Size: 1 },
            { Key: 'docs/reports/Q3/', Size: 0 },
            { Key: 'docs/reports/Q3/b.txt', Size: 5 },
          ],
          NextContinuationToken: undefined,
        };
      },
    };
    const adapter = new S3Adapter({ client: client as any, bucket: 'bucket', sdk: SDK as any });

    const result = await adapter.list('/docs/', { search: 'Q3' });

    expect(Array.isArray(result)).toBe(true);
    expect(commands[0]).toMatchObject({ Prefix: 'docs/', MaxKeys: 1000 });
    expect(commands[0].Delimiter).toBeUndefined();

    const entries = result as any[];
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'a.txt', type: 'file', path: '/docs/a.txt' }),
        expect.objectContaining({ name: 'Q3', type: 'directory', path: '/docs/reports/Q3' }),
        expect.objectContaining({ name: 'b.txt', type: 'file', path: '/docs/reports/Q3/b.txt' }),
      ]),
    );
  });

  it('skips the directory placeholder object that has the same key as the prefix', async () => {
    const client = {
      send: async () => ({
        Contents: [
          { Key: 'docs/', Size: 0 },
          { Key: 'docs/a.txt', Size: 1 },
        ],
        NextContinuationToken: undefined,
      }),
    };
    const adapter = new S3Adapter({ client: client as any, bucket: 'bucket', sdk: SDK as any });

    const result = await adapter.list('/docs/', { search: 'a' });

    expect(Array.isArray(result)).toBe(true);
    expect((result as any[]).map((entry) => entry.name)).toEqual(['a.txt']);
  });
});

describe('S3Adapter visible offsets', () => {
  it.each([1, 2, 3])('does not count the folder marker with page size %i', async (limit) => {
    const keys = ['docs/', 'docs/a', 'docs/b', 'docs/c', 'docs/d'];
    const client = {
      async send({ input }: { input: { MaxKeys: number; ContinuationToken?: string } }) {
        const from = Number(input.ContinuationToken || 0);
        const to = from + input.MaxKeys;
        return {
          Contents: keys.slice(from, to).map((Key) => ({ Key })),
          IsTruncated: to < keys.length,
          NextContinuationToken: to < keys.length ? String(to) : undefined,
        };
      },
    };
    const adapter = new S3Adapter({ client: client as never, bucket: 'bucket', sdk: SDK as never });
    const read = async (offset: number, continuationToken?: string) => {
      const page = await adapter.list('/docs/', { limit, offset, continuationToken });
      if (Array.isArray(page)) throw new Error('expected a page');
      return page;
    };
    const files: string[] = [];
    for (let offset = 0; offset <= 5; offset += limit) {
      const page = await read(offset);
      files.push(...page.entries.map((e) => e.name));
    }
    expect(files).toEqual(['a', 'b', 'c', 'd']);
    const first = await read(0);
    expect(await read(limit, first.nextContinuationToken)).toEqual(await read(limit));
  });
});
