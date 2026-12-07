/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, it, expect } from 'vitest';
import { defaultDecision, policy, hash, rowInput, uiInput, workflowInput, grantInput } from '../contracts';
import { graphMatches, grantRuleFor, validateNodes } from '../workflows';
import { checkFilter } from '../records';
import { fieldsAllowed } from '../native';
describe('builder contracts', () => {
  it('defaults UI edits to auto, records/workflows to ask, and honors explicit ask/block rules', () => {
    expect(defaultDecision('ui.field')).toBe('auto');
    expect(defaultDecision('ui.design')).toBe('auto');
    expect(defaultDecision('records.one')).toBe('ask');
    expect(defaultDecision('workflow.save')).toBe('ask');
    expect(policy(['ui.design'], [])).toBe('auto');
    expect(policy(['records.one'], [])).toBe('ask');
    expect(policy(['ui.field', 'records.one'], [{ operation: 'ui.field', mode: 'auto' }])).toBe('ask');
    expect(policy(['ui.design'], [{ operation: 'ui.design', mode: 'ask' }])).toBe('ask');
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
  it('validates multi-field, removeField, moveField, and target-optional configure UI operations', () => {
    const parsed = uiInput.parse({
      operations: [
        { kind: 'addField', fields: ['status', 'stage'] },
        { kind: 'removeField', field: 'id' },
        { kind: 'moveField', sourceField: 'stage', targetField: 'status', position: 'before' },
        { kind: 'configure', settings: { title: 'Updated block', pageSize: 20, showRowNumbers: true } },
        {
          kind: 'compose',
          blocks: [
            { key: 'note', type: 'markdown', title: 'Guide', content: 'Hello' },
            { key: 'orders_tbl', type: 'table', collection: 'orders', title: 'Orders' },
            { key: 'board', type: 'kanban', collection: 'orders', title: 'Board', groupField: 'status' },
            {
              key: 'schedule',
              type: 'calendar',
              collection: 'orders',
              title: 'Schedule',
              startField: 'dueAt',
            },
            { key: 'portal', type: 'iframe', title: 'Docs', url: 'https://docs.nocobase.com', height: 420 },
          ],
          rows: [['note'], ['orders_tbl', 'board'], ['schedule', 'portal']],
        },
      ],
    });
    expect(parsed.operations).toHaveLength(5);
    expect(
      uiInput.safeParse({
        operations: [{ kind: 'compose', blocks: [{ key: 'xss', type: 'iframe', title: 'Bad', url: 'javascript:1' }] }],
      }).success,
    ).toBe(false);
    expect(uiInput.safeParse({ operations: [{ kind: 'addField' }] }).success).toBe(false);
    expect(
      uiInput.safeParse({ operations: [{ kind: 'configure', settings: { content: '{{$env.SECRET}}' } }] }).success,
    ).toBe(false);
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
