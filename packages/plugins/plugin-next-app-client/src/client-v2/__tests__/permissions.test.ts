// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { getPermissionChanges, toggleRoute, type AppRoute } from '../permissions';

// group 1 > page 2 (hidden default tab 3), page 4 (tabs 5 and 6)
const routes: AppRoute[] = [
  {
    id: 1,
    children: [
      { id: 2, children: [{ id: 3, hidden: true }] },
      { id: 4, children: [{ id: 5 }, { id: 6 }] },
    ],
  },
];

const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);

describe('toggleRoute', () => {
  it('grants a page with its hidden tab and ancestors but not its siblings', () => {
    expect(sorted(toggleRoute(routes, [], 2, true))).toEqual([1, 2, 3]);
  });

  it('keeps the parent while another child is still granted', () => {
    expect(sorted(toggleRoute(routes, [1, 2, 3, 4, 5, 6], 5, false))).toEqual([1, 2, 3, 4, 6]);
  });

  it('removes parents left without a granted visible child', () => {
    expect(toggleRoute(routes, [1, 2, 3], 2, false)).toEqual([]);
  });
});

describe('getPermissionChanges', () => {
  it('only reports changes for routes of the app', () => {
    expect(getPermissionChanges(routes, [1, 2, 99], [1, 4])).toEqual({ add: [4], remove: [2] });
  });
});
