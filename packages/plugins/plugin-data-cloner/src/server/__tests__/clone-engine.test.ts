// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import MssqlQuery from 'sequelize/lib/dialects/mssql/query';
import PostgresQuery from 'sequelize/lib/dialects/postgres/query';
import MysqlQuery from 'sequelize/lib/dialects/mysql/query';
import SqliteQuery from 'sequelize/lib/dialects/sqlite/query';
import { describe, expect, it, vi } from 'vitest';
import { CloneEngineService } from '../services/CloneEngineService';

function fixture(dialect = 'mssql', checkpoint?: number | string, targetDialect = dialect) {
  const cache = new Map<string, unknown>();
  const sourceQuery = vi
    .fn()
    .mockResolvedValueOnce([[{ id: 1 }]])
    .mockResolvedValueOnce([[{ id: 2 }]])
    .mockResolvedValue([[]]);
  const bulkInsert = vi.fn();
  const targetQuery = vi.fn(async () => [[{ max_sync_value: null }]]);
  const targetTransaction = vi.fn(async (fn: (tx: object) => Promise<unknown>) => {
    const fakeTx = { id: 'tx-1' };
    return fn(fakeTx);
  });
  const describeTargetTable = vi.fn(async () => ({
    id: { primaryKey: true, autoIncrement: true },
  }));

  const table = {
    id: 10,
    task_id: 1,
    table_name: 'orders',
    sort_column: 'id',
    last_sync_value: checkpoint,
    status: 'pending',
    total_records: 2,
    cloned_records: 0,
  };
  const task = {
    id: 1,
    source_datasource_key: 'source',
    target_datasource_key: 'target',
    status: 'ready',
    chunk_size: 1000,
    total_tables: 1,
    completed_tables: 0,
  };
  const tableRepo = { find: vi.fn(async () => [table]), update: vi.fn() };
  const taskRepo = { findById: vi.fn(async () => task), update: vi.fn() };
  const source = {
    sequelize: {
      query: sourceQuery,
      getDialect: () => dialect,
      getQueryInterface: () => ({ quoteIdentifier: (name: string) => `"${name}"` }),
    },
  };
  const target = {
    sequelize: {
      query: targetQuery,
      transaction: targetTransaction,
      getDialect: () => targetDialect,
      getQueryInterface: () => ({
        bulkInsert,
        describeTable: describeTargetTable,
        quoteIdentifier: (name: string) => `"${name}"`,
      }),
    },
  };
  const app = {
    cache: {
      get: async (key: string) => cache.get(key),
      set: async (key: string, value: unknown) => {
        cache.set(key, value);
      },
    },
    db: { getRepository: (name: string) => (name === 'clone_tasks' ? taskRepo : tableRepo) },
    dataSourceManager: { get: (name: string) => ({ collectionManager: { db: name === 'source' ? source : target } }) },
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  };
  const engine = new CloneEngineService(app as unknown as Application);
  return {
    app,
    engine,
    cache,
    sourceQuery,
    targetQuery,
    targetTransaction,
    describeTargetTable,
    bulkInsert,
    tableRepo,
    taskRepo,
    table,
    task,
  };
}

describe('clone chunk and task completion', () => {
  it.each([
    ['mssql', MssqlQuery],
    ['postgres', PostgresQuery],
    ['mysql', MysqlQuery],
    ['sqlite', SqliteQuery],
  ])('binds every chunk and resume checkpoint using the %s formatter', async (dialect, Query) => {
    const { engine, sourceQuery, bulkInsert, cache } = fixture(dialect as string, 0);
    await engine.startTask(1, { chunkSize: 1 });
    expect(bulkInsert).toHaveBeenCalledTimes(2);
    expect(sourceQuery.mock.calls.map(([, options]) => options.bind)).toEqual([[0], [1], [2]]);
    for (const [sql, options] of sourceQuery.mock.calls) {
      const [formatted, binds] = Query.formatBindParameters(sql, options.bind, dialect);
      expect(sql).toContain('> $1');
      expect(formatted).toBeTypeOf('string');
      expect(Object.values(binds)).toEqual(options.bind);
    }
    expect(cache.get('CloneTask:1:status')).toBe('completed');
  });

  it('pins MSSQL SET IDENTITY_INSERT ON/OFF and bulkInsert to the same transaction and skips non-identity tables', async () => {
    const { engine, targetQuery, targetTransaction, bulkInsert, describeTargetTable } = fixture('postgres', 0, 'mssql');
    await engine.startTask(1, { chunkSize: 1 });

    expect(targetTransaction).toHaveBeenCalledTimes(2);
    const txCalls = targetQuery.mock.calls.filter(([sql]) => String(sql).includes('IDENTITY_INSERT'));
    expect(txCalls).toHaveLength(4);
    expect(txCalls[0]).toEqual(['SET IDENTITY_INSERT "orders" ON', { transaction: { id: 'tx-1' } }]);
    expect(txCalls[1]).toEqual(['SET IDENTITY_INSERT "orders" OFF', { transaction: { id: 'tx-1' } }]);
    expect(bulkInsert).toHaveBeenCalledWith('orders', [{ id: 1 }], { transaction: { id: 'tx-1' } });

    // Non-identity table skips IDENTITY_INSERT completely
    targetQuery.mockClear();
    describeTargetTable.mockResolvedValue({ code: { primaryKey: true, autoIncrement: false } } as never);
    const secondRun = fixture('mssql', 0, 'mssql');
    secondRun.describeTargetTable.mockResolvedValue({ id: { primaryKey: true, autoIncrement: false } });
    await secondRun.engine.startTask(1, { chunkSize: 2 });
    const identityCalls = secondRun.targetQuery.mock.calls.filter(([sql]) => String(sql).includes('IDENTITY_INSERT'));
    expect(identityCalls).toHaveLength(0);
  });

  it('serializes Date sort checkpoints as ISO-8601 strings and recovers MAX(sort_column) after crash', async () => {
    const ts = new Date('2026-11-29T03:00:00.000Z');
    const { engine, sourceQuery, targetQuery, tableRepo, table } = fixture('postgres');
    table.status = 'error';
    table.last_sync_value = undefined;
    targetQuery.mockResolvedValueOnce([[{ max_sync_value: 5 }]]);
    sourceQuery
      .mockReset()
      .mockResolvedValueOnce([[{ id: ts }]])
      .mockResolvedValue([[]]);

    await engine.startTask(1, { chunkSize: 10 });

    expect(sourceQuery.mock.calls[0]?.[1]).toEqual({ bind: [5] });
    expect(tableRepo.update).toHaveBeenCalledWith({
      filterByTk: 10,
      values: {
        last_sync_value: '2026-11-29T03:00:00.000Z',
        cloned_records: 1,
      },
    });
  });

  it('does not report success after a table failed and retries error tables on the next start', async () => {
    const { engine, sourceQuery, cache, tableRepo } = fixture();
    sourceQuery.mockReset().mockRejectedValueOnce(new Error('source unavailable'));
    await engine.startTask(1);
    expect(cache.get('CloneTask:1:status')).toBe('error');
    expect(tableRepo.update).toHaveBeenCalledWith({
      filterByTk: 10,
      values: { status: 'error', error_message: 'source unavailable' },
    });
    sourceQuery.mockResolvedValue([[]]);
    await engine.startTask(1);
    expect(tableRepo.find).toHaveBeenCalledWith({
      filter: { task_id: 1, status: { $in: ['pending', 'running', 'paused', 'error'] } },
      sort: ['id'],
    });
    expect(cache.get('CloneTask:1:status')).toBe('completed');
  });

  it('reports worker rejection as task error', async () => {
    const { engine, tableRepo, cache } = fixture();
    tableRepo.update.mockRejectedValue(new Error('cannot update table status'));
    await engine.startTask(1);
    expect(cache.get('CloneTask:1:status')).toBe('error');
  });

  it('retains pause status from cache or persisted DB state (HA cross-node pause)', async () => {
    const { engine, sourceQuery, cache, tableRepo, task } = fixture();
    sourceQuery.mockReset().mockImplementation(async () => {
      // Simulate another HA node updating DB status to paused without touching this node's memory cache
      task.status = 'paused';
      return [[]];
    });
    await engine.startTask(1);
    expect(cache.get('CloneTask:1:status')).toBe('paused');
    expect(tableRepo.update).toHaveBeenCalledWith({
      filter: { task_id: 1, status: 'running' },
      values: { status: 'paused' },
    });
  });

  it('skips duplicate concurrent execution when lockManager reports lock contention', async () => {
    const { app, engine, sourceQuery } = fixture();
    (app as Record<string, unknown>).lockManager = {
      tryAcquire: vi.fn(async () => {
        const err = new Error('lock is locked');
        err.name = 'LockAcquireError';
        throw err;
      }),
    };
    await engine.startTask(1);
    expect(sourceQuery).not.toHaveBeenCalled();
  });
});
