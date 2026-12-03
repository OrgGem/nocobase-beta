/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { record } from './protocol';

export const BROWSER_SEARCH_TOOL = 'sandbox_browser_search';
export const BROWSER_OPEN_TOOL = 'sandbox_browser_open';
export const BROWSER_ACT_TOOL = 'sandbox_browser_act';

export const BROWSER_LIMITS = {
  query: 500,
  url: 2048,
  value: 2000,
  selector: 300,
  summary: 16_000,
  extract: 24_000,
  results: 15,
  elements: 60,
  pins: 10,
  timeoutMs: 30_000,
} as const;

export const SEARCH_SOURCES = [
  'auto',
  'wikipedia',
  'wikidata',
  'duckduckgo',
  'github',
  'npm',
  'stackoverflow',
  'hackernews',
  'openalex',
  'custom',
  'google',
] as const;

export type SearchSource = (typeof SEARCH_SOURCES)[number];

export const BROWSER_ACTIONS = ['click', 'fill', 'filter', 'scroll', 'extract', 'back'] as const;
export type BrowserActionType = (typeof BROWSER_ACTIONS)[number];

export const SCROLL_DIRECTIONS = ['up', 'down', 'top', 'bottom'] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

export type ClientSearchConfig = {
  googleApiKey?: string;
  googleCx?: string;
  customSearchUrl?: string;
};

export type BrowserSearchRequest = {
  query: string;
  engine: SearchSource;
  limit: number;
  timeoutMs: number;
};

export type BrowserOpenRequest = {
  url?: string;
  ref?: string;
  timeoutMs: number;
};

export type BrowserActRequest = {
  action: BrowserActionType;
  ref?: string;
  selector?: string;
  value?: string;
  direction?: ScrollDirection;
  timeoutMs: number;
};

export type SearchResultItem = {
  ref: string;
  title: string;
  url: string;
  snippet: string;
  source: string;
};

export type InteractiveElement = {
  ref: string;
  tag: 'a' | 'button' | 'input' | 'table' | 'section';
  label: string;
  href?: string;
};

export type BrowserPageSnapshot = {
  ok: boolean;
  view: 'serp' | 'page';
  url: string;
  title: string;
  source: string;
  summary: string;
  results: SearchResultItem[];
  elements: InteractiveElement[];
  extracted?: unknown;
  pinnedSnippets: string[];
  corsNotice?: string;
  error?: string;
};

export type BrowserFrameState = {
  url: string;
  title: string;
  view: 'idle' | 'serp' | 'page';
  busy: boolean;
  step: string;
  canGoBack: boolean;
  pinnedCount: number;
};

function parseTimeout(value: unknown, fallback = 15_000): number {
  const timeout = value ?? fallback;
  if (!Number.isInteger(timeout) || Number(timeout) < 200 || Number(timeout) > BROWSER_LIMITS.timeoutMs) {
    throw new Error('Invalid browser sandbox timeout');
  }
  return Number(timeout);
}

export function validateHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > BROWSER_LIMITS.url) {
    throw new Error('Invalid browser sandbox URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid browser sandbox URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Only public HTTPS URLs without credentials are allowed in browser sandbox');
  }
  return parsed.href;
}

export function validateSearchRequest(value: unknown): BrowserSearchRequest {
  const data = record(value);
  const query = typeof data.query === 'string' ? data.query.trim() : '';
  if (!query || query.length > BROWSER_LIMITS.query) {
    throw new Error('Invalid browser search query');
  }
  const engine = (typeof data.engine === 'string' ? data.engine : 'auto') as SearchSource;
  if (!SEARCH_SOURCES.includes(engine)) {
    throw new Error('Invalid browser search source');
  }
  const limitRaw = data.limit ?? 8;
  if (!Number.isInteger(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > BROWSER_LIMITS.results) {
    throw new Error('Invalid browser search limit');
  }
  return {
    query,
    engine,
    limit: Number(limitRaw),
    timeoutMs: parseTimeout(data.timeoutMs, 15_000),
  };
}

export function validateOpenRequest(value: unknown): BrowserOpenRequest {
  const data = record(value);
  const ref = typeof data.ref === 'string' && data.ref.trim() ? data.ref.trim() : undefined;
  const url = typeof data.url === 'string' && data.url.trim() ? validateHttpsUrl(data.url) : undefined;
  if (!ref && !url) {
    throw new Error('Either ref or an HTTPS url is required');
  }
  if (ref && !/^e\d{1,4}$/.test(ref)) {
    throw new Error('Invalid element reference');
  }
  return { ref, url, timeoutMs: parseTimeout(data.timeoutMs, 15_000) };
}

export function validateActRequest(value: unknown): BrowserActRequest {
  const data = record(value);
  const action = data.action as BrowserActionType;
  if (!BROWSER_ACTIONS.includes(action)) {
    throw new Error('Invalid browser action');
  }
  const ref = typeof data.ref === 'string' && data.ref.trim() ? data.ref.trim() : undefined;
  if (ref && !/^e\d{1,4}$/.test(ref)) {
    throw new Error('Invalid element reference');
  }
  const selector = typeof data.selector === 'string' && data.selector.trim() ? data.selector.trim() : undefined;
  if (selector && selector.length > BROWSER_LIMITS.selector) {
    throw new Error('Invalid CSS selector');
  }
  const textValue = typeof data.value === 'string' ? data.value.slice(0, BROWSER_LIMITS.value) : undefined;
  const direction = data.direction !== undefined ? (data.direction as ScrollDirection) : undefined;
  if (direction !== undefined && !SCROLL_DIRECTIONS.includes(direction)) {
    throw new Error('Invalid scroll direction');
  }
  if (action === 'click' && !ref) {
    throw new Error('Action click requires a target ref');
  }
  if ((action === 'fill' || action === 'filter') && textValue === undefined) {
    throw new Error('Action fill/filter requires a value');
  }
  return {
    action,
    ref,
    selector,
    value: textValue,
    direction: direction ?? (action === 'scroll' ? 'down' : undefined),
    timeoutMs: parseTimeout(data.timeoutMs, 15_000),
  };
}

export function sanitizeClientSearchConfig(value: unknown): ClientSearchConfig {
  const data = record(value);
  const googleApiKey = typeof data.googleApiKey === 'string' ? data.googleApiKey.trim().slice(0, 200) : '';
  const googleCx = typeof data.googleCx === 'string' ? data.googleCx.trim().slice(0, 120) : '';
  let customSearchUrl = '';
  if (typeof data.customSearchUrl === 'string' && data.customSearchUrl.trim()) {
    customSearchUrl = validateHttpsUrl(data.customSearchUrl);
  }
  return {
    ...(googleApiKey ? { googleApiKey } : {}),
    ...(googleCx ? { googleCx } : {}),
    ...(customSearchUrl ? { customSearchUrl } : {}),
  };
}

export function validateBrowserSnapshot(value: unknown): BrowserPageSnapshot {
  const data = record(value);
  if (typeof data.ok !== 'boolean' || (data.view !== 'serp' && data.view !== 'page')) {
    throw new Error('Invalid browser sandbox snapshot');
  }
  const url = typeof data.url === 'string' ? data.url.slice(0, BROWSER_LIMITS.url) : '';
  const title = typeof data.title === 'string' ? data.title.slice(0, 500) : '';
  const source = typeof data.source === 'string' ? data.source.slice(0, 120) : 'browser';
  const summary = typeof data.summary === 'string' ? data.summary.slice(0, BROWSER_LIMITS.summary) : '';
  const rawResults = Array.isArray(data.results) ? data.results.slice(0, BROWSER_LIMITS.results) : [];
  const results: SearchResultItem[] = rawResults.map((entry, idx) => {
    const item = record(entry);
    return {
      ref: typeof item.ref === 'string' && /^e\d{1,4}$/.test(item.ref) ? item.ref : `e${idx + 1}`,
      title: String(item.title ?? '').slice(0, 300),
      url: typeof item.url === 'string' ? item.url.slice(0, BROWSER_LIMITS.url) : '',
      snippet: String(item.snippet ?? '').slice(0, 600),
      source: String(item.source ?? '').slice(0, 80),
    };
  });
  const rawElements = Array.isArray(data.elements) ? data.elements.slice(0, BROWSER_LIMITS.elements) : [];
  const allowedTags = new Set(['a', 'button', 'input', 'table', 'section']);
  const elements: InteractiveElement[] = rawElements.map((entry, idx) => {
    const item = record(entry);
    const tag = allowedTags.has(String(item.tag)) ? (String(item.tag) as InteractiveElement['tag']) : 'section';
    return {
      ref: typeof item.ref === 'string' && /^e\d{1,4}$/.test(item.ref) ? item.ref : `e${idx + 1}`,
      tag,
      label: String(item.label ?? '').slice(0, 240),
      ...(typeof item.href === 'string' && item.href ? { href: item.href.slice(0, BROWSER_LIMITS.url) } : {}),
    };
  });
  const pinnedSnippets = Array.isArray(data.pinnedSnippets)
    ? data.pinnedSnippets
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, BROWSER_LIMITS.pins)
        .map((item) => item.slice(0, 1000))
    : [];
  let extracted: unknown;
  if (data.extracted !== undefined) {
    const serialized = JSON.stringify(data.extracted);
    if (serialized && serialized.length <= BROWSER_LIMITS.extract) {
      extracted = JSON.parse(serialized);
    }
  }
  return {
    ok: data.ok,
    view: data.view,
    url,
    title,
    source,
    summary,
    results,
    elements,
    ...(extracted !== undefined ? { extracted } : {}),
    pinnedSnippets,
    ...(typeof data.corsNotice === 'string' && data.corsNotice ? { corsNotice: data.corsNotice.slice(0, 500) } : {}),
    ...(typeof data.error === 'string' && data.error ? { error: data.error.slice(0, 1000) } : {}),
  };
}
