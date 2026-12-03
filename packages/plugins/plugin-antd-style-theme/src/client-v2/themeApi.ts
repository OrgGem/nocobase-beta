// SPDX-License-Identifier: Apache-2.0

import type { APIClient, ThemeConfig } from '@nocobase/client-v2';
import { theme } from 'antd';
import type { ThemeId } from '../types';

export const THEME_STORAGE_KEY = 'antd-style-theme';
export const ANTD_STYLE_THEME_REFRESH_EVENT = 'antd-style-theme:refresh';

type ThemeApi = Pick<APIClient, 'request'>;
type StoredConfig = Omit<ThemeConfig, 'algorithm'> & {
  algorithm?: ThemeConfig['algorithm'] | string | string[];
};
export interface StoredThemeItem {
  id: ThemeId;
  config: StoredConfig | null;
  optional?: boolean;
  isBuiltIn?: boolean;
  uid?: string;
  default?: boolean;
}
export interface ThemeItem extends Omit<StoredThemeItem, 'config'> {
  config: ThemeConfig | null;
}
const algorithms = {
  defaultAlgorithm: theme.defaultAlgorithm,
  darkAlgorithm: theme.darkAlgorithm,
  compactAlgorithm: theme.compactAlgorithm,
};

function decodeAlgorithm(value: NonNullable<StoredConfig['algorithm']>) {
  const values = Array.isArray(value) ? value : [value];
  const decoded = values.flatMap((algorithm) => {
    if (typeof algorithm === 'function') return [algorithm];
    return Object.prototype.hasOwnProperty.call(algorithms, algorithm)
      ? [algorithms[algorithm as keyof typeof algorithms]]
      : [];
  });
  return Array.isArray(value) ? decoded : decoded[0];
}

export function isSameThemeId(a: unknown, b: unknown): boolean {
  return (
    (typeof a === 'number' || typeof a === 'string') &&
    (typeof b === 'number' || typeof b === 'string') &&
    String(a) === String(b)
  );
}

export function deserializeTheme(item: StoredThemeItem): ThemeItem {
  if (!item.config) return { ...item, config: null };
  const { algorithm, ...config } = item.config;
  return { ...item, config: { ...config, ...(algorithm ? { algorithm: decodeAlgorithm(algorithm) } : {}) } };
}

export function serializeTheme(item: ThemeItem): string {
  if (!item.config) return JSON.stringify(item);
  const { algorithm, ...config } = item.config;
  const values = Array.isArray(algorithm) ? algorithm : algorithm ? [algorithm] : [];
  const encoded = values.flatMap((value) => {
    const name = Object.entries(algorithms).find(([, fn]) => fn === value || fn.toString() === value.toString())?.[0];
    return name ? [name] : [];
  });
  return JSON.stringify({
    ...item,
    config: { ...config, ...(encoded.length ? { algorithm: Array.isArray(algorithm) ? encoded : encoded[0] } : {}) },
  });
}

export function normalizeTheme(config: ThemeConfig | null | undefined, fallback: ThemeConfig): ThemeConfig {
  if (!config) return fallback;
  const mergedToken = {
    ...fallback.token,
    ...config.token,
    motionUnit: config.token?.motionUnit ?? fallback.token?.motionUnit,
    colorSettings: config.token?.colorSettings ?? fallback.token?.colorSettings,
  };
  return { ...config, token: mergedToken };
}

export function getUserThemeId(user: unknown): ThemeId | undefined {
  if (!user || typeof user !== 'object' || !('systemSettings' in user)) return;
  const settings = user.systemSettings;
  if (!settings || typeof settings !== 'object') return;
  if ('antdStyleThemeId' in settings) {
    const preferredId = (settings as { antdStyleThemeId?: unknown }).antdStyleThemeId;
    if (preferredId === null) return undefined;
    if (typeof preferredId === 'number' || typeof preferredId === 'string') return preferredId;
  }
  if ('themeId' in settings) {
    const legacyId = (settings as { themeId?: unknown }).themeId;
    return typeof legacyId === 'number' || typeof legacyId === 'string' ? legacyId : undefined;
  }
}

export interface ThemeRefreshEventDetail {
  themeId?: ThemeId | null;
  themes?: ThemeItem[];
}

interface ThemeCacheEntry {
  items?: ThemeItem[];
  inflight?: Promise<ThemeItem[]>;
  expiresAt: number;
}

const THEME_CACHE_TTL_MS = 5000;
const themeCache = new WeakMap<ThemeApi, ThemeCacheEntry>();

export function getEffectiveTheme(items: ThemeItem[], id?: ThemeId): ThemeItem | undefined {
  return items.find((item) => isSameThemeId(item.id, id)) || items.find((item) => item.default);
}

export function setCachedThemes(api: ThemeApi, items: ThemeItem[]): void {
  themeCache.set(api, {
    items,
    expiresAt: Date.now() + THEME_CACHE_TTL_MS,
  });
}

export function invalidateThemesCache(api: ThemeApi): void {
  themeCache.delete(api);
}

export async function listThemes(api: ThemeApi, options?: { force?: boolean }): Promise<ThemeItem[]> {
  const now = Date.now();
  const existing = themeCache.get(api);
  if (!options?.force) {
    if (existing?.items && existing.expiresAt > now) {
      return existing.items;
    }
    if (existing?.inflight) {
      return existing.inflight;
    }
  }

  const inflight = api
    .request<{ data: StoredThemeItem[] }>({
      url: 'antdStyleThemeConfig:list',
      params: { sort: 'id', paginate: false },
    })
    .then((response) => {
      const items = (response?.data?.data || []).map(deserializeTheme);
      themeCache.set(api, { items, expiresAt: Date.now() + THEME_CACHE_TTL_MS });
      return items;
    })
    .catch((err) => {
      const current = themeCache.get(api);
      if (current?.inflight === inflight) {
        themeCache.delete(api);
      }
      throw err;
    });

  themeCache.set(api, {
    items: existing?.items,
    inflight,
    expiresAt: existing?.expiresAt ?? 0,
  });
  return inflight;
}

export function setUserThemeIdInMemory(user: unknown, themeId: ThemeId | null): void {
  if (!user || typeof user !== 'object') return;
  const record = user as { systemSettings?: Record<string, unknown> | null };
  if (!record.systemSettings || typeof record.systemSettings !== 'object') {
    record.systemSettings = {};
  }
  record.systemSettings.antdStyleThemeId = themeId;
  record.systemSettings.themeId = themeId;
}

export function dispatchThemeRefresh(detail?: ThemeRefreshEventDetail, eventBus?: EventTarget | null): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ThemeRefreshEventDetail>(ANTD_STYLE_THEME_REFRESH_EVENT, { detail }));
  }
  if (eventBus && typeof eventBus.dispatchEvent === 'function') {
    eventBus.dispatchEvent(new CustomEvent<ThemeRefreshEventDetail>(ANTD_STYLE_THEME_REFRESH_EVENT, { detail }));
  }
}

export async function updateUserTheme(api: ThemeApi, themeId: ThemeId | null) {
  await api.request({ url: 'users:updateAntdStyleTheme', method: 'post', data: { themeId } });
}
