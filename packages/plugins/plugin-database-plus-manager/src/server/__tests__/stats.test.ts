// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { getStats, listCollections } from '../utils/stats';

function makeCollection(tableName = 'users') {
  return {
    tableName: () => tableName,
    fields: new Map([
      [
        'username',
        {
          name: 'username',
          type: 'string',
          options: { field: 'user_name', uiSchema: { title: '{{t("Username")}}' } },
        },
      ],
    ]),
    model: {
      primaryKeyAttribute: 'id',
      getTableName: () => tableName,
      getAttributes: () => ({
        id: { field: 'id', primaryKey: true, allowNull: false, type: 'INTEGER' },
        username: { field: 'user_name', primaryKey: false, allowNull: true, type: 'VARCHAR' },
      }),
    },
  };
}

function makeStatsDb() {
  return {
    getCollection: () => makeCollection(),
    getRepository: () => ({
      getEstimatedRowCount: async () => 123,
      count: async () => 120,
    }),
    queryInterface: {
      collectionTableExists: async () => true,
      listViews: async () => [{ name: 'v_users' }],
      showTableDefinition: async () => ({ columns: [] }),
      getAutoIncrementInfo: async () => ({ currentVal: 120 }),
    },
  };
}

describe('stats utils', () => {
  it('builds collection stats with column metadata', async () => {
    const stats = await getStats(makeStatsDb(), 'users');
    expect(stats.tableName).toBe('users');
    expect(stats.tableExists).toBe(true);
    expect(stats.estimatedRowCount).toBe(123);
    expect(stats.rowCount).toBe(120);
    expect(stats.autoIncrement).toEqual({ currentVal: 120 });
    expect(stats.columns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'user_name', fieldName: 'username', title: 'Username' }),
      ]),
    );
  });

  it('lists non-system collections by default and includes system collections when requested', async () => {
    const db = {
      getCollection: (name: string) => makeCollection(name),
      getRepository: () => ({
        getEstimatedRowCount: async () => 10,
        find: async () => [
          { get: () => ({ name: 'users', title: 'Users' }) },
          { get: () => ({ name: 'roles', title: '{{t("Roles")}}', options: { origin: 'system' } }) },
        ],
      }),
    };
    const defaultList = await listCollections(db);
    expect(defaultList).toHaveLength(1);
    expect(defaultList[0].name).toBe('users');

    const withSystem = await listCollections(db, { includeSystem: true });
    expect(withSystem).toHaveLength(2);
    expect(withSystem.find((item) => item.name === 'roles')).toMatchObject({
      title: 'Roles',
      isSystem: true,
    });
  });
});
