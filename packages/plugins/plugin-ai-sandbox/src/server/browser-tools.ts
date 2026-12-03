/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { ToolsOptions, ToolsRuntime } from '@nocobase/ai';
import { z } from 'zod';
import {
  BROWSER_ACTIONS,
  BROWSER_ACT_TOOL,
  BROWSER_LIMITS,
  BROWSER_OPEN_TOOL,
  BROWSER_SEARCH_TOOL,
  SCROLL_DIRECTIONS,
  SEARCH_SOURCES,
} from '../shared/browser-protocol';
import { NS, record } from '../shared/protocol';

export function relayFrontendToolResult(ctx: Context, _args: unknown, runtime: ToolsRuntime) {
  const values = record(ctx.action.params.values);
  const results = Array.isArray(values.toolCallResults) ? values.toolCallResults : [];
  const entry = results.map(record).find((item) => item.id === runtime.toolCallId);
  const result = record(entry?.result);
  if (
    !['success', 'error'].includes(String(result.status)) ||
    typeof result.content !== 'string' ||
    result.content.length > 300_000
  ) {
    return { status: 'error' as const, content: ctx.t('No browser execution result was returned', { ns: NS }) };
  }
  // All search and browser requests execute strictly in the user's browser sandbox; server never fetches or verifies external URLs.
  return { status: result.status as 'success' | 'error', content: result.content };
}

export const browserSearchTool: ToolsOptions = {
  scope: 'GENERAL',
  execution: 'frontend',
  defaultPermission: 'ALLOW',
  introduction: {
    title: `{{t("Search web in browser sandbox", { ns: "${NS}" })}}`,
    about: `{{t("Run public web search directly in the user's browser sandbox", { ns: "${NS}" })}}`,
  },
  definition: {
    name: BROWSER_SEARCH_TOOL,
    description:
      "Search safe public web sources directly from the current user browser inside an isolated Cap'n Web sandbox iframe — NO API KEY and NO backend search required. " +
      'Prompts the user for search consent in the chat card when needed, renders interactive search results in Live View, ' +
      'and returns relevance-ranked items with element refs (e1, e2, ...) that can be opened with sandbox_browser_open. ' +
      'Default engine="auto" federates key-free CORS sources in parallel (DuckDuckGo Instant & Official Sites, Wikipedia VI/EN, Wikidata Official Websites, GitHub, npm, StackOverflow, HackerNews web stories, and OpenAlex). ' +
      'Prefer engine="auto" unless targeting a specific source ("wikipedia", "wikidata", "duckduckgo", "github", "npm", "stackoverflow", "hackernews", "openalex").',
    schema: z.object({
      query: z.string().min(1).max(BROWSER_LIMITS.query),
      engine: z.enum(SEARCH_SOURCES).optional(),
      limit: z.number().int().min(1).max(BROWSER_LIMITS.results).optional(),
      timeoutMs: z.number().int().min(200).max(BROWSER_LIMITS.timeoutMs).optional(),
    }),
  },
  invoke: async (ctx, args, runtime) => relayFrontendToolResult(ctx, args, runtime),
};

export const browserOpenTool: ToolsOptions = {
  scope: 'GENERAL',
  execution: 'frontend',
  defaultPermission: 'ALLOW',
  introduction: {
    title: `{{t("Open page in browser sandbox", { ns: "${NS}" })}}`,
    about: `{{t("Open and read a search result or HTTPS page in the browser sandbox", { ns: "${NS}" })}}`,
  },
  definition: {
    name: BROWSER_OPEN_TOOL,
    description:
      'Open a search result by ref (e.g. "e1") or a public HTTPS URL inside the current user browser sandbox iframe without requiring any API key. ' +
      'Fetches content directly from the browser via zero-key CORS resolvers (Wikipedia, GitHub, npm, StackOverflow, HackerNews, direct CORS HTML/JSON, and public Markdown reader fallback), ' +
      'sanitizes and renders it in Live View, and returns clean readable text plus interactive element refs (e1, e2, ...) for sandbox_browser_act.',
    schema: z.object({
      ref: z
        .string()
        .regex(/^e\d{1,4}$/)
        .optional(),
      url: z.string().url().max(BROWSER_LIMITS.url).optional(),
      timeoutMs: z.number().int().min(200).max(BROWSER_LIMITS.timeoutMs).optional(),
    }),
  },
  invoke: async (ctx, args, runtime) => relayFrontendToolResult(ctx, args, runtime),
};

export const browserActTool: ToolsOptions = {
  scope: 'GENERAL',
  execution: 'frontend',
  defaultPermission: 'ASK',
  introduction: {
    title: `{{t("Interact with browser sandbox", { ns: "${NS}" })}}`,
    about: `{{t("Click, filter, scroll or extract structured data in the browser sandbox", { ns: "${NS}" })}}`,
  },
  definition: {
    name: BROWSER_ACT_TOOL,
    description:
      'Automate DOM actions inside the current user browser sandbox iframe with live visual highlights. ' +
      'Supported actions: "click" (requires ref, opens/toggles target element), "filter" or "fill" (requires value, filters visible results/rows or fills an input), ' +
      '"scroll" (direction: "down" | "up" | "top" | "bottom"), "extract" (extracts structured table/list/section data by ref or CSS selector), and "back" (navigates back in sandbox history).',
    schema: z.object({
      action: z.enum(BROWSER_ACTIONS),
      ref: z
        .string()
        .regex(/^e\d{1,4}$/)
        .optional(),
      selector: z.string().min(1).max(BROWSER_LIMITS.selector).optional(),
      value: z.string().max(BROWSER_LIMITS.value).optional(),
      direction: z.enum(SCROLL_DIRECTIONS).optional(),
      timeoutMs: z.number().int().min(200).max(BROWSER_LIMITS.timeoutMs).optional(),
    }),
  },
  invoke: async (ctx, args, runtime) => relayFrontendToolResult(ctx, args, runtime),
};

export const browserSandboxTools: ToolsOptions[] = [browserSearchTool, browserOpenTool, browserActTool];
