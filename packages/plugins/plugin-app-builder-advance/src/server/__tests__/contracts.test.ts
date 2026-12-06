/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import { policy, hash, rowInput, workflowInput, grantInput } from '../contracts';
import { graphMatches, grantRuleFor, validateNodes } from '../workflows';
import { checkFilter } from '../records';
import { fieldsAllowed } from '../native';
describe('builder contracts', () => {
  it('uses the most restrictive policy including missing operations', () => {
    expect(policy(['ui.design'], [])).toBe('ask');
    expect(policy(['ui.field', 'ui.design'], [{ operation: 'ui.field', mode: 'auto' }])).toBe('ask');
    expect(
      policy(
        ['ui.design'],
        [
          { operation: 'ui.design', mode: 'auto' },
          { operation: 'ui.design', mode: 'block' },
        ],
      ),
    ).toBe('block');
    expect(hash({ a: 1, b: 2 })).toEqual(hash({ b: 2, a: 1 }));
  });
  it('accepts only typed business changes and declared native filter operators', () => {
    expect(rowInput.safeParse({ collection: 'orders', key: 1, values: { status: '{{$env.secret}}' } }).success).toBe(
      false,
    );
    expect(() => checkFilter({ hidden: { $eq: 1 } }, new Set(['visible']))).toThrow();
    expect(() => checkFilter({ visible: { $in: 'wrong' } }, new Set(['visible']))).toThrow();
    expect(() => fieldsAllowed({ whitelist: ['status'] }, ['owner'], 'update')).toThrow();
    expect(() => fieldsAllowed({ fields: [] }, ['id'], 'list')).toThrow();
  });
  it('checks branches, persisted graph and delegated field coverage', () => {
    const def = workflowInput.parse({
      mode: 'draft',
      title: 'Review',
      trigger: { type: 'action', collection: 'orders' },
      nodes: [{ type: 'end', key: 'end', title: 'End' }],
    });
    if (def.mode !== 'draft') throw new Error();
    expect(() => validateNodes([...def.nodes, ...def.nodes])).toThrow();
    expect(
      graphMatches(def, { config: { collection: 'orders' }, type: 'action', sync: true }, [
        { key: 'end', type: 'update', config: {} },
      ]),
    ).toBe(false);
    const grant = grantInput.parse({
      workflowKey: 'review',
      userId: 3,
      role: 'worker',
      secretRef: 'APP_BUILDER_KEY_WORKER',
      triggers: ['schedule'],
      enabled: true,
      rules: [{ collection: 'orders', action: 'update', fields: ['status'] }],
    });
    expect(() =>
      grantRuleFor(grant, { action: 'update', dataSource: 'main', collection: 'orders', key: 1, values: { owner: 4 } }),
    ).toThrow();
  });
});
