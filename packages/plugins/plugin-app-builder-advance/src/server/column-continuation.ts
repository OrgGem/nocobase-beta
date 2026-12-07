/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'node:crypto';
import { AIMessageChunk, createMiddleware } from 'langchain';
import { AIEmployee } from '@nocobase/plugin-ai';
import en from '../locale/en-US.json';
import vi from '../locale/vi-VN.json';
import { array, list, object, TAB_CONTEXT, TOOLS } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { chatRequests } from './native';

const [inspect, plan, , , submit] = TOOLS;
const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const unquote = (text: string) => normalize(text.replace(/^["'“‘«`]|["'”’»`]$/gu, ''));

function json(value: unknown): Dict {
  if (typeof value !== 'string') return object(value);
  try {
    return object(JSON.parse(value));
  } catch {
    return {};
  }
}

function columnLabels(request: string) {
  const text = normalize(request).replace(/[.!]$/, '');
  const vietnamese = /^(?:(?:hãy|vui lòng) )?thêm (?:cột|trường) (.+?) (?:vào|cho) bảng (.+)$/u.exec(text);
  const parts = vietnamese ?? /^(?:please )?add (?:the )?(?:column|field) (.+?) to (?:the )?table (.+)$/u.exec(text);
  if (parts) return { field: unquote(parts[1]), table: unquote(parts[2]), language: vietnamese ? vi : en };
}

function matchingTables(surface: Dict, title: string) {
  const models = list(surface.models);
  return array(surface.tableOrder)
    .map((uid) => models.find((m) => m.uid === uid && m.type === 'TableBlockModel'))
    .filter((m): m is Dict => !!m && typeof m.title === 'string' && normalize(m.title) === title);
}

export function columnChoice(request: string, position: number, surface: Dict) {
  const labels = columnLabels(request);
  if (!labels || surface.selected !== surface.tabUid || typeof surface.tabUid !== 'string') return;
  const tables = matchingTables(surface, labels.table);
  const table = tables[position];
  if (tables.length < 2 || typeof table?.uid !== 'string') return;
  const fields = list(table.fields).filter((f) =>
    [f.name, f.title].some((s) => typeof s === 'string' && normalize(s) === labels.field),
  );
  if (fields.length !== 1 || typeof fields[0].name !== 'string' || array(table.columns).includes(fields[0].name))
    return;
  return { tab: surface.tabUid, candidates: tables.map((t) => t.uid), target: table.uid, field: fields[0].name };
}

type Choice = NonNullable<ReturnType<typeof columnChoice>>;
type Call = { name: string; args: Dict };

function callChunk(call: Call, id: string) {
  return new AIMessageChunk({
    id: randomUUID(),
    content: '',
    tool_call_chunks: [{ name: call.name, args: JSON.stringify(call.args), id, index: 0, type: 'tool_call_chunk' }],
  });
}

function toolResult(content: unknown) {
  const result = json(content);
  if ('status' in result && 'content' in result) return result.status === 'success' ? json(result.content) : {};
  return result;
}

export function clarifyTable(tab: string, text: string) {
  const labels = columnLabels(text);
  if (!labels) return;
  const id = randomUUID();
  let inspected = false;
  return createMiddleware({
    name: 'AtlasTableClarification',
    wrapModelCall: async (request, handler) => {
      if (!inspected && request.tools.some((tool) => tool.name === inspect)) {
        inspected = true;
        return callChunk({ name: inspect, args: {} }, id);
      }
      const last = request.messages.at(-1);
      if (last?.type === 'tool' && 'tool_call_id' in last && last.tool_call_id === id) {
        const surface = toolResult(last.content);
        if (surface.selected === tab && surface.tabUid === tab && matchingTables(surface, labels.table).length > 1) {
          return new AIMessageChunk({
            id: randomUUID(),
            content: labels.language['Which matching table should receive the column, in display order?'],
          });
        }
      }
      return handler(request);
    },
  });
}

export function nextColumnCall(
  previous: Choice,
  request: string,
  position: number,
  last?: { name: string; result: Dict },
): Call | undefined {
  if (!last) return { name: inspect, args: {} };
  if (last.name === inspect) {
    const fresh = columnChoice(request, position, last.result);
    if (
      fresh &&
      fresh.tab === previous.tab &&
      fresh.field === previous.field &&
      fresh.target === previous.target &&
      fresh.candidates.length === previous.candidates.length &&
      fresh.candidates.every((uid, index) => uid === previous.candidates[index])
    ) {
      return { name: plan, args: { target: fresh.target, field: fresh.field } };
    }
  }
  if (last.name === plan) {
    const ops = list(object(last.result.preview).operations);
    if (
      ops.length === 1 &&
      ops[0].kind === 'addField' &&
      ops[0].target === previous.target &&
      ops[0].field === previous.field &&
      last.result.state === 'planned' &&
      typeof last.result.planId === 'string'
    ) {
      return { name: submit, args: { planId: last.result.planId } };
    }
  }
}

function tablePosition(text: unknown) {
  if (typeof text !== 'string') return -1;
  const reply = normalize(text).replace(/[.!]$/, '');
  if (/^(?:bảng (?:thứ (?:nhất|một)|1)|(?:the )?first table)$/.test(reply)) return 0;
  if (/^(?:bảng (?:thứ (?:hai|2)|2)|(?:the )?second table)$/.test(reply)) return 1;
  return -1;
}

async function continuation(employee: AIEmployee, position: number) {
  const history = await employee.aiChatConversation.listMessages();
  const user = [...history].reverse().find((m) => m.role === 'user');
  if (!user || typeof user.content?.content !== 'string') return;
  const turn = history.slice(history.indexOf(user) + 1).filter((m) => m.role === 'atlas');
  if (!turn.some((m) => /[?？]/.test(String(m.content?.content)) && /bảng|table/i.test(String(m.content?.content))))
    return;
  if (turn.some((m) => m.toolCalls?.some((t) => t.name === plan || t.name === submit))) return;
  const inspected = [...turn].reverse().find((m) => m.toolCalls?.some((t) => t.name === inspect));
  const call = inspected?.toolCalls?.find((t) => t.name === inspect);
  if (!inspected || !call) return;
  const saved = await employee.getToolCallResult(inspected.messageId, call.id);
  if (saved?.status !== 'success' || saved.sessionId !== employee.sessionId) return;
  const request = user.content.content;
  const choice = columnChoice(request, position, json(saved.content));
  if (!choice) return;
  const picked = history
    .flatMap((m) =>
      m.role === 'user' ? [list(m.workContext).filter((a) => a.type === TAB_CONTEXT || a.type === 'flow-model')] : [],
    )
    .filter((items) => items.length)
    .pop();
  if (picked?.length !== 1 || picked[0].type !== TAB_CONTEXT || picked[0].uid !== choice.tab) return;

  // The native agent still executes every tool, including its permission checks, interrupts and approval card.
  let outstanding: { id: string; name: string } | undefined;
  return createMiddleware({
    name: 'AtlasColumnChoice',
    wrapModelCall: async (modelRequest, handler) => {
      const last = modelRequest.messages.at(-1);
      let result: Dict = {};
      if (outstanding) {
        if (last?.type !== 'tool' || !('tool_call_id' in last) || last.tool_call_id !== outstanding.id)
          return handler(modelRequest);
        result = toolResult(last.content);
      }
      const next = nextColumnCall(choice, request, position, outstanding && { name: outstanding.name, result });
      if (!next) {
        const instruction =
          outstanding?.name === submit
            ? 'Report the actual submission result. For pending, point to the approval card.'
            : 'Explain the tool result. If the table choices or field changed, ask for clarification again.';
        return handler({ ...modelRequest, tools: [], systemMessage: modelRequest.systemMessage.concat(instruction) });
      }
      if (!modelRequest.tools.some((tool) => tool.name === next.name)) return handler(modelRequest);
      outstanding = { name: next.name, id: randomUUID() };
      return callChunk(next, outstanding.id);
    },
  });
}

function uiSurfaceGuidance() {
  const hint =
    '\nA live NocoBase UI surface (Pick block or page/tab) is attached to this chat (persisted across turns). Whenever the user asks to create new blocks on a page/tab, add, remove, hide, or reorder columns/fields, change block or column settings (title, pageSize, sorting, layout, markdown content, width, label), add/remove actions, or arrange blocks, do NOT follow any data-query-only prompt in the attachment and never claim UI editing is unavailable. Execute the ENTIRE tool chain in this turn without stopping after an introductory text announcement: call app_builder_inspect_surface first (on an empty page/tab it returns availableBlockTypes and availableCollections with fields), then immediately call app_builder_plan_ui (use {"operations":[{"kind":"compose","blocks":[...],"rows":[...]}]} to create new blocks on an attached page/tab), then immediately call app_builder_submit before writing your final reply.';
  return createMiddleware({
    name: 'AtlasUiSurfaceGuidance',
    wrapModelCall: async (modelRequest, handler) => {
      if (!modelRequest.tools.some((tool) => tool.name === inspect)) return handler(modelRequest);
      return handler({ ...modelRequest, systemMessage: modelRequest.systemMessage.concat(hint) });
    },
  });
}

// NocoBase 2.x exposes createAgent with a middleware list but no employee-specific middleware registry.
// Only the active plugin's Atlas send request can install this per-run continuation.
let installed = false;
export function installColumnContinuation() {
  if (installed) return;
  const createAgent = AIEmployee.prototype.createAgent;
  AIEmployee.prototype.createAgent = async function (options) {
    const ctx = chatRequests.getStore();
    const values = object(ctx?.action.params.values);
    const messages = list(values.messages);
    const user = messages.find((m) => m.role === 'user');
    const text = object(user?.content).content;
    if (
      ctx?.action.actionName === 'sendMessages' &&
      this.from === 'main-agent' &&
      values.sessionId === this.sessionId &&
      !values.editingMessageId &&
      messages.filter((m) => m.role === 'user').length === 1 &&
      !array(user?.attachments).length &&
      options.middleware?.length
    ) {
      const items = list(user?.workContext);
      const surfaceItems = items.filter((i) => i.type === TAB_CONTEXT || i.type === 'flow-model');
      const isAtlas = this.employee.get('username') === 'atlas' && values.aiEmployee === 'atlas';
      const position = tablePosition(text);
      let guard;
      if (
        isAtlas &&
        typeof text === 'string' &&
        items.length === 1 &&
        items[0].type === TAB_CONTEXT &&
        typeof items[0].uid === 'string'
      ) {
        guard = clarifyTable(items[0].uid, text);
      } else if (isAtlas && position >= 0 && !items.length) {
        guard = await continuation(this, position);
      }
      if (!guard) {
        let hasRememberedSurface = surfaceItems.length > 0;
        if (!hasRememberedSurface && typeof this.aiChatConversation?.listMessages === 'function') {
          const prior = await this.aiChatConversation.listMessages();
          hasRememberedSurface = prior.some(
            (m) =>
              m.role === 'user' && list(m.workContext).some((a) => a.type === TAB_CONTEXT || a.type === 'flow-model'),
          );
        }
        if (hasRememberedSurface) guard = uiSurfaceGuidance();
      }
      if (guard) return createAgent.call(this, { ...options, middleware: [...options.middleware, guard] });
    }
    return createAgent.call(this, options);
  };
  installed = true;
}
