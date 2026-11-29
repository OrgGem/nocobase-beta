// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { normalizeIndexFields, removeIndex as removeIndexController } from '../controllers/indexes';
import { addIndex, listIndexes, removeIndex } from '../utils/indexes';

function makeDb(indexes: Array<Record<string, unknown>> = [{ name: 'idx_users_name' }]) {
  const showIndex = vi.fn(async () => indexes);
  const add = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const db = {
    sequelize: { getQueryInterface: () => ({ showIndex, addIndex: add, removeIndex: remove }) },
  };
  return { db, showIndex, add, remove };
}

describe('index utils and controller guards', () => {
  it('lists indexes for a table', async () => {
    const { db, showIndex } = makeDb();
    await listIndexes(db, 'users');
    expect(showIndex).toHaveBeenCalledWith('users');
  });

  it('adds an index with name, fields, and optional unique flag', async () => {
    const { db, add } = makeDb();
    await addIndex(db, 'users', { name: 'idx_users_name', fields: ['name'] });
    expect(add).toHaveBeenCalledWith('users', ['name'], { name: 'idx_users_name' });

    await addIndex(db, 'users', {
      name: 'uniq_users_email',
      fields: [{ attribute: 'email', order: 'DESC' }],
      unique: true,
    });
    expect(add).toHaveBeenCalledWith('users', [{ attribute: 'email', order: 'DESC' }], {
      name: 'uniq_users_email',
      unique: true,
    });
  });

  it('preserves column order and prefix length when normalizing fields', () => {
    expect(
      normalizeIndexFields(['status', { attribute: 'created_at', order: 'desc' }, { attribute: 'slug', length: 64 }]),
    ).toEqual(['status', { attribute: 'created_at', order: 'DESC' }, { attribute: 'slug', length: 64 }]);
  });

  it('removes a non-primary index and blocks removing primary key indexes', async () => {
    const { db, remove } = makeDb([
      { name: 'users_pkey', primary: true },
      { name: 'idx_users_name', primary: false },
    ]);
    await removeIndex(db, 'users', 'idx_users_name');
    expect(remove).toHaveBeenCalledWith('users', 'idx_users_name');

    const ctx = {
      db,
      action: { params: { tableName: 'users', indexName: 'users_pkey' } },
      throw: (status: number, message: string) => {
        throw Object.assign(new Error(message), { status });
      },
    };
    await expect(removeIndexController(ctx, vi.fn())).rejects.toThrow('Cannot remove a primary key index');
  });
});
