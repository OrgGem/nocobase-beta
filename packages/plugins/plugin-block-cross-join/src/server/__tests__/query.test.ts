// SPDX-License-Identifier: Apache-2.0

import { ACL } from '@nocobase/acl';
import type { Context } from '@nocobase/actions';
import { dataWrapping } from '../../../../../core/server/src/middlewares/data-wrapping';
import { describe, expect, it, vi } from 'vitest';
import { crossJoinQuery } from '../actions/cross-join-query';

function fixture(role = 'reader') {
  const acl = new ACL();
  acl.define({ role: 'reader', actions: { 'orders:list': { fields: ['id', 'ownerId'], filter: { ownerId: 7 } } } });
  acl.define({ role: 'root' });
  const externalAcl = new ACL();
  externalAcl.define({
    role: 'reader',
    actions: { 'details:list': { fields: ['id', 'label'], filter: { visible: true } } },
  });
  const repo = { find: vi.fn(async () => [{ id: 1, ownerId: 7 }]), count: vi.fn(async () => 1) };
  const joinRepo = { find: vi.fn(async () => [{ id: 1, label: 'Visible' }]) };
  const sources = {
    main: { acl, collectionManager: { getRepository: () => repo } },
    external: { acl: externalAcl, collectionManager: { getRepository: () => joinRepo } },
  };
  const config = {
    primarySource: { dataSource: 'main', collection: 'orders', filter: { id: 1 } },
    joins: [{ dataSource: 'external', collection: 'details', joinType: 'left', leftField: 'id', rightField: 'id' }],
    columns: [],
  };
  const ctx = {
    app: { dataSourceManager: { get: (name: string) => sources[name] } },
    state: { currentRoles: [role], currentUser: { id: 7 } },
    action: { params: { config, page: 1, pageSize: 20 } },
    throw: (status: number) => {
      throw Object.assign(new Error('denied'), { status });
    },
  } as unknown as Context;
  return { ctx, config, repo, joinRepo };
}

describe('cross join data permissions and response', () => {
  it('applies filters and fields on every datasource and wraps the rows exactly once', async () => {
    const { ctx, repo, joinRepo } = fixture();
    await dataWrapping()(ctx, () => crossJoinQuery(ctx, async () => undefined));
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({ fields: ['id', 'ownerId'], filter: { $and: [{ id: 1 }, { ownerId: 7 }] } }),
    );
    expect(repo.count).toHaveBeenCalledWith(expect.objectContaining({ filter: { $and: [{ id: 1 }, { ownerId: 7 }] } }));
    expect(joinRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: ['id', 'label'],
        filter: { $and: [{ visible: true }, { id: { $in: ['1'] } }] },
      }),
    );
    expect(ctx.body).toEqual({
      data: [{ 'primary.id': 1, 'primary.ownerId': 7, 'join0.id': 1, 'join0.label': 'Visible' }],
      meta: { page: 1, pageSize: 20, count: 1 },
    });
  });

  it('denies ungranted roles before reading either repository', async () => {
    const { ctx, repo, joinRepo } = fixture('member');
    await expect(crossJoinQuery(ctx, vi.fn())).rejects.toMatchObject({ status: 403 });
    expect(repo.find).not.toHaveBeenCalled();
    expect(joinRepo.find).not.toHaveBeenCalled();
  });

  it.each(['column', 'join', 'sort', 'filter'])('denies a restricted field used as %s', async (kind) => {
    const { ctx, repo } = fixture();
    const config = ctx.action.params.config;
    if (kind === 'column') config.columns = [{ source: 0, field: 'secret' }];
    if (kind === 'join') config.joins[0].leftField = 'secret';
    if (kind === 'sort') ctx.action.params.sort = ['-secret'];
    if (kind === 'filter') config.primarySource.filter = { secret: 'hidden' };
    await expect(crossJoinQuery(ctx, vi.fn())).rejects.toMatchObject({ status: 403 });
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('checks join permission even when the primary source has no rows', async () => {
    const { ctx, config, repo } = fixture();
    config.joins[0].collection = 'private';
    repo.find.mockResolvedValue([]);
    await expect(crossJoinQuery(ctx, vi.fn())).rejects.toMatchObject({ status: 403 });
    expect(repo.find).not.toHaveBeenCalled();
  });
});

describe('cross-join boundaries', () => {
  it('retains duplicate fields, aliases and JSON keys using the same stable keys on every row', async () => {
    const { ctx, joinRepo } = fixture();
    const cfg = ctx.action.params.config;
    cfg.joins[0].leftField = 'ownerId';
    joinRepo.find.mockResolvedValue([
      { id: 7, label: '{"name":"joined"}' },
      { id: 7, label: '{}' },
    ]);
    cfg.columns = [
      { source: 0, field: 'id' },
      { source: 1, field: 'id' },
      { source: 0, field: 'ownerId', alias: 'join0.id' },
      { source: 0, field: 'id', alias: 'info.name' },
      { source: 1, field: 'label', alias: 'info', jsonExpand: ['name'] },
    ];
    await crossJoinQuery(ctx, vi.fn());
    expect(ctx.body.rows).toEqual(
      ['joined', null].map((value) => ({
        id: 1,
        'join0.id_2': 7,
        'join0.id': 7,
        'info.name': 1,
        'join0.info.name': value,
      })),
    );
  });
  it.each([9999, 10000, 10001])('visits a primary match at position %i', async (size) => {
    const { ctx, repo, joinRepo } = fixture();
    ctx.action.params.config.joins[0].joinType = 'inner';
    const data = Array.from({ length: size }, (_, i) => ({ id: i + 1, ownerId: 7 }));
    repo.find.mockImplementation(async (...args: unknown[]) => {
      const { offset, limit } = args[0] as { offset: number; limit: number };
      return data.slice(offset, offset + limit);
    });
    joinRepo.find.mockResolvedValue([{ id: size, label: 'last' }]);
    await crossJoinQuery(ctx, vi.fn());
    expect(ctx.body).toMatchObject({ count: 1, rows: [{ 'primary.id': size, 'join0.label': 'last' }] });
  });
  it('fails explicitly when a repository ignores pagination', async () => {
    const { ctx, repo } = fixture();
    ctx.action.params.config.joins[0].joinType = 'inner';
    repo.find.mockResolvedValue(Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, ownerId: 7 })));
    await expect(crossJoinQuery(ctx, vi.fn())).rejects.toThrow('repeated page');
    expect(repo.find).toHaveBeenCalledTimes(2);
  });
  it('paginates secondary matches beyond 10000 too', async () => {
    const { ctx, joinRepo } = fixture();
    ctx.action.params.config.joins[0].joinType = 'inner';
    ctx.action.params.page = 501;
    Object.assign(joinRepo, { collection: { filterTargetKey: 'label' } });
    const data = Array.from({ length: 10001 }, (_, i) => ({ id: 1, label: String(i) }));
    joinRepo.find.mockImplementation(async (...args: unknown[]) => {
      const { offset, limit } = args[0] as { offset: number; limit: number };
      return data.slice(offset, offset + limit);
    });
    await crossJoinQuery(ctx, vi.fn());
    expect(ctx.body).toMatchObject({ count: 10001, rows: [{ 'join0.label': '10000' }] });
  });

  it('does not sort on _id for Elasticsearch collections and avoids forcing id on composite-PK or keyless views', async () => {
    const { ctx, joinRepo } = fixture();
    Object.assign(joinRepo, { collection: { filterTargetKey: '_id' } });
    joinRepo.find.mockResolvedValue([{ _id: 'doc-1', id: 1, label: 'es-row' }]);
    await crossJoinQuery(ctx, vi.fn());
    const esCall = joinRepo.find.mock.calls[0][0] as Record<string, unknown>;
    expect(esCall.sort).toBeUndefined();

    const compositeFixture = fixture();
    Object.assign(compositeFixture.joinRepo, {
      collection: { filterTargetKey: null, model: { primaryKeyAttributes: ['id', 'label'] } },
    });
    await crossJoinQuery(compositeFixture.ctx, vi.fn());
    expect(compositeFixture.joinRepo.find).toHaveBeenCalledWith(expect.objectContaining({ sort: ['id', 'label'] }));

    const keylessFixture = fixture();
    Object.assign(keylessFixture.joinRepo, {
      collection: { filterTargetKey: null, model: { primaryKeyAttributes: [] }, getField: () => undefined },
    });
    await crossJoinQuery(keylessFixture.ctx, vi.fn());
    const keylessCall = keylessFixture.joinRepo.find.mock.calls[0][0] as Record<string, unknown>;
    expect(keylessCall.sort).toBeUndefined();
  });

  it('clamps invalid page and pageSize values and enforces scan row caps', async () => {
    const { ctx, repo } = fixture();
    ctx.action.params.page = -3;
    ctx.action.params.pageSize = 999999;
    await crossJoinQuery(ctx, vi.fn());
    expect(repo.find).toHaveBeenCalledWith(expect.objectContaining({ limit: 500, offset: 0 }));
    expect(ctx.body).toMatchObject({ page: 1, pageSize: 500 });

    const prevLimit = process.env.CROSS_JOIN_MAX_SCAN_ROWS;
    process.env.CROSS_JOIN_MAX_SCAN_ROWS = '1500';
    try {
      const capped = fixture();
      capped.ctx.action.params.config.joins[0].joinType = 'inner';
      const data = Array.from({ length: 2001 }, (_, i) => ({ id: i + 1, ownerId: 7 }));
      capped.repo.find.mockImplementation(async (...args: unknown[]) => {
        const { offset, limit } = args[0] as { offset: number; limit: number };
        return data.slice(offset, offset + limit);
      });
      await expect(crossJoinQuery(capped.ctx, vi.fn())).rejects.toThrow('maximum scan row limit');
    } finally {
      if (prevLimit === undefined) delete process.env.CROSS_JOIN_MAX_SCAN_ROWS;
      else process.env.CROSS_JOIN_MAX_SCAN_ROWS = prevLimit;
    }
  });
});
