// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { resolveRpaMoneyAccount } from '../plugin';

describe('resolveRpaMoneyAccount RBAC check', () => {
  it('returns undefined when user lacks r_rpa_money role without querying users', async () => {
    const rolesUsersFindOne = vi.fn(async () => null);
    const usersFindOne = vi.fn(async () => null);
    const db = {
      getRepository: (name: string) => ({
        findOne: name === 'rolesUsers' ? rolesUsersFindOne : usersFindOne,
      }),
    };

    const result = await resolveRpaMoneyAccount(db, '42');
    expect(result).toBeUndefined();
    expect(rolesUsersFindOne).toHaveBeenCalledWith({
      filter: { userId: '42', roleName: 'r_rpa_money' },
      fields: ['userId'],
    });
    expect(usersFindOne).not.toHaveBeenCalled();
  });

  it('resolves user profile when r_rpa_money role is assigned', async () => {
    const values: Record<string, unknown> = {
      id: 42,
      nickname: 'Alice',
      username: 'alice',
      passwordChangeTz: 1700000000000,
    };
    const db = {
      getRepository: (name: string) => ({
        findOne: async () =>
          name === 'rolesUsers'
            ? { get: () => 42 }
            : {
                get: (key: string) => values[key],
              },
      }),
    };

    const result = await resolveRpaMoneyAccount(db, '42');
    expect(result).toEqual({ name: 'Alice', passwordChangedAt: 1700000000000 });
  });
});
