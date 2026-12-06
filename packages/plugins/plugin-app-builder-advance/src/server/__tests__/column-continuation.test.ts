/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it, vi } from 'vitest';
import { AIEmployee } from '@nocobase/plugin-ai';
import type { Context } from '@nocobase/actions';
import { AIMessageChunk, createAgent, createMiddleware, FakeToolCallingModel, tool } from 'langchain';
import { z } from 'zod';
import { clarifyTable, columnChoice, installColumnContinuation, nextColumnCall } from '../column-continuation';
import { chatRequests } from '../native';

const request = 'Thêm cột Trạng thái vào bảng “Đơn hàng đã duyệt”.';
const models = ['unrelated', 'a', 'b'].map((uid) => ({
  uid,
  title: uid === 'unrelated' ? 'Other' : 'Đơn hàng đã duyệt',
  type: 'TableBlockModel',
  columns: ['number'],
  fields: [{ title: 'Trạng thái', name: 'status' }],
}));
const surface = { selected: 'tab', tabUid: 'tab', tableOrder: ['unrelated', 'b', 'a'], models };
const choice = columnChoice(request, 1, surface);
if (!choice) throw new Error('Invalid table choice fixture');
describe('confirmed table column', () => {
  it.each([
    [request.normalize('NFD'), 'Đơn hàng đã duyệt', 'Bạn muốn thêm cột vào bảng thứ mấy'],
    ['Add column Trạng thái to table “Thêm đơn hàng”.', 'Thêm đơn hàng', 'Which of the matching tables'],
  ])('asks in the language of the command: %s', async (command, title, question) => {
    const guard = clarifyTable('tab', command);
    if (!guard) throw new Error('Expected a table clarification');
    const inspect = tool(
      async () => JSON.stringify({ ...surface, models: models.map((model) => ({ ...model, title })) }),
      { name: 'app_builder_inspect_surface', description: 'Inspect the tab', schema: z.object({}) },
    );
    const middleware = [guard];
    const agent = createAgent({
      model: new FakeToolCallingModel({}),
      stateSchema: z.object({}).passthrough(),
      middleware,
      tools: [inspect],
    });
    const result = await agent.invoke({ messages: [{ role: 'user', content: command }] });
    expect(result.messages.at(-1)?.content).toContain(question);
  });
  it('streams all three native calls even when the model supplies no tool calls', async () => {
    type Options = Parameters<AIEmployee['createAgent']>[0];
    const original = AIEmployee.prototype.createAgent;
    const sentinel = new Error('agent options captured');
    let middleware: Options['middleware'];
    vi.spyOn(AIEmployee.prototype, 'createAgent').mockImplementation(async (options) => {
      middleware = options.middleware;
      throw sentinel;
    });
    try {
      installColumnContinuation();
      const employee = Object.assign(Object.create(AIEmployee.prototype) as AIEmployee, {
        from: 'main-agent',
        sessionId: 's',
        employee: { get: () => 'atlas' },
        aiChatConversation: {
          listMessages: async () => [
            { role: 'user', content: { content: request }, workContext: [{ type: 'app-builder-tab', uid: 'tab' }] },
            { role: 'atlas', messageId: 'm', toolCalls: [{ name: 'app_builder_inspect_surface', id: 'inspect' }] },
            { role: 'atlas', content: { content: 'Bạn chọn bảng nào?' } },
          ],
        },
        getToolCallResult: async () => ({ sessionId: 's', status: 'success', content: JSON.stringify(surface) }),
      });
      const values = {
        sessionId: 's',
        aiEmployee: 'atlas',
        messages: [{ role: 'user', content: { content: 'bảng thứ hai' } }],
      };
      const ctx = Object.assign(Object.create(null) as Context, {
        action: { actionName: 'sendMessages', params: { values } },
      });
      let gathered: AIMessageChunk | undefined;
      const observer = createMiddleware({
        name: 'Existing',
        wrapModelCall: async (input, next) => {
          const response = await next(input);
          if ('tool_calls' in response && response.tool_calls?.length) {
            expect(response).toBeInstanceOf(AIMessageChunk);
            const chunk = response as AIMessageChunk;
            gathered = gathered ? gathered.concat(chunk) : chunk;
          }
          return response;
        },
      });
      await expect(
        chatRequests.run(ctx, () => employee.createAgent({ provider: Object.create(null), middleware: [observer] })),
      ).rejects.toBe(sentinel);
      expect(middleware?.map((m) => m.name)).toContain('AtlasColumnChoice');
      const results = {
        app_builder_inspect_surface: surface,
        app_builder_plan_ui: {
          state: 'planned',
          planId: 'p',
          preview: { operations: [{ kind: 'addField', target: 'a', field: 'status' }] },
        },
        app_builder_submit: { state: 'pending' },
      };
      const executed: string[] = [];
      const tools = Object.entries(results).map(([name, result]) =>
        tool(
          async () => {
            executed.push(name);
            return JSON.stringify(result);
          },
          {
            name,
            description: name,
            schema: z.object({
              target: z.string().optional(),
              field: z.string().optional(),
              planId: z.string().optional(),
            }),
          },
        ),
      );
      const installedMiddleware: (typeof observer)[] = middleware ?? [];
      const agent = createAgent({
        model: new FakeToolCallingModel({}),
        stateSchema: z.object({}).passthrough(),
        tools,
        middleware: installedMiddleware,
      });
      await agent.invoke({ messages: [{ role: 'user', content: 'bảng thứ hai' }] });
      expect(executed).toEqual(Object.keys(results));
      expect(gathered).toBeDefined();
    } finally {
      vi.restoreAllMocks();
      AIEmployee.prototype.createAgent = original;
    }
  });
  it('uses the second matching table in the layout and only submits its exact preview', () => {
    expect(choice.target).toBe('a');
    expect(nextColumnCall(choice, request, 1)).toEqual({ name: 'app_builder_inspect_surface', args: {} });
    expect(nextColumnCall(choice, request, 1, { name: 'app_builder_inspect_surface', result: surface })).toEqual({
      name: 'app_builder_plan_ui',
      args: { target: 'a', field: 'status' },
    });
    const op = { kind: 'addField', target: 'a', field: 'status' };
    const preview = (target: string) => ({
      name: 'app_builder_plan_ui',
      result: { state: 'planned', planId: 'p', preview: { operations: [{ ...op, target }] } },
    });
    expect(nextColumnCall(choice, request, 1, preview('a'))).toEqual({
      name: 'app_builder_submit',
      args: { planId: 'p' },
    });
    expect(nextColumnCall(choice, request, 1, preview('b'))).toBeUndefined();
    expect(
      nextColumnCall(choice, request, 1, { name: 'app_builder_submit', result: { state: 'pending' } }),
    ).toBeUndefined();
  });
  it('stops before planning when order, selection, field visibility or ambiguity changes', () => {
    for (const result of [
      { ...surface, tableOrder: ['a', 'b'] },
      { ...surface, tabUid: 'another' },
      {},
      { ...surface, models: models.map((m) => ({ ...m, columns: ['status'] })) },
      {
        ...surface,
        models: models.map((m) => ({ ...m, fields: [...m.fields, { title: 'Trạng thái', name: 'state' }] })),
      },
    ])
      expect(nextColumnCall(choice, request, 1, { name: 'app_builder_inspect_surface', result })).toBeUndefined();
    expect(columnChoice('Đừng thêm cột Trạng thái vào bảng “Đơn hàng đã duyệt”.', 1, surface)).toBeUndefined();
  });
});
