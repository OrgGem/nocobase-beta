// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { introspectIndex } from '../data-source/ElasticsearchDataSource';
import { ElasticsearchRepository } from '../data-source/ElasticsearchRepository';

async function setup() {
  const properties = {
    sku: { type: 'keyword' },
    name: { type: 'text', fields: { keyword: { type: 'keyword' } } },
    details: { type: 'text' },
  };
  const client = {
    indices: { getMapping: vi.fn(async () => ({ catalog: { mappings: { properties } } })) },
    search: vi.fn().mockResolvedValue({ hits: { total: 0, hits: [] } }),
    get: vi.fn(),
    count: vi.fn().mockResolvedValue({ count: 0 }),
  };
  const options = await introspectIndex(client as never, 'catalog');
  const repo = new ElasticsearchRepository({
    options,
    collectionManager: { esClient: client },
    getField: (key: string) => ({ options: options.fields.find((f) => f.name === key) }),
  } as never);
  return { repo, client };
}

describe('Elasticsearch reads', () => {
  it.each([
    ['sku', 'sku'],
    ['name', 'name.keyword'],
    ['details', 'details'],
  ])('uses the mapped wildcard field for %s', async (key, target) => {
    const { repo, client } = await setup();
    expect(await repo.findAndCount({ filter: { [key]: { $includes: 'abc' } } })).toEqual([[], 0]);
    expect(client.search.mock.calls[0][0].body.query).toEqual({ wildcard: { [target]: '*abc*' } });
  });
  it('propagates failed requests while retaining document-not-found and empty results', async () => {
    const { repo, client } = await setup();
    const failure = new Error('timeout');
    client.search.mockRejectedValue(failure);
    client.get
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(
        Object.assign(new Error('missing'), { meta: { statusCode: 404, body: { found: false } } }),
      );
    client.count.mockRejectedValueOnce(failure);
    await expect(repo.find()).rejects.toBe(failure);
    await expect(repo.findAndCount()).rejects.toBe(failure);
    await expect(repo.count()).rejects.toBe(failure);
    await expect(repo.findOne({ filterByTk: 'a' })).rejects.toBe(failure);
    expect((await repo.findOne({ filterByTk: 'b' })).toJSON()).toEqual({});
    expect(await repo.count()).toBe(0);
  });

  it('rejects HTTP success with a timeout or incomplete shard results', async () => {
    const { client, repo } = await setup();
    client.search.mockResolvedValueOnce({ timed_out: true }).mockResolvedValueOnce({ _shards: { failed: 1 } });
    client.count.mockResolvedValueOnce({ _shards: { failed: 1 } });
    await expect(repo.find()).rejects.toThrow('timed out');
    await expect(repo.findAndCount()).rejects.toThrow('shard failures');
    await expect(repo.count()).rejects.toThrow('shard failures');
    await expect(repo.findAndCount()).resolves.toEqual([[], 0]);
  });
});
