// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Select } from 'antd';
import { useACLContext } from '@nocobase/client';
import { useApp } from '@nocobase/client-v2';
import {
  isTransientRequestError,
  type PluginSettingsLookupManager,
  resolvePluginSettingsName,
} from '../shared/pluginSettingsHelpers';
import { useRolesCheckRefresh } from '../shared/useRolesCheckRefresh';
import type {
  EmbedSettingsPluginOption,
  EmbedSettingsTabOption,
  AllowedPluginRecord,
  PluginSettingEntry,
  EmbedSettingsPluginOptionsResult,
} from './types';

const MAX_TRANSIENT_RETRIES = 4;
const BASE_RETRY_DELAY_MS = 1500;

interface WsEventSource {
  on?: (type: string, listener: () => void) => void;
  off?: (type: string, listener: () => void) => void;
}

const TEMPLATE_RE = /\{\{\s*t\(\s*(['"])(.*?)\1\s*(?:,\s*(\{.*?\}))?\)\s*\}\}/;

/**
 * Resolve a possibly-`{{t("...")}}`-wrapped label to a display string using the
 * v2 app i18n instance.
 */
function stringifyLabel(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value || fallback;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    const label = value.map((item) => stringifyLabel(item, '')).join('');
    return label || fallback;
  }
  if (React.isValidElement(value)) {
    return stringifyLabel((value.props as { children?: unknown }).children, fallback);
  }
  return fallback;
}

function compileLabel(
  app: { i18n?: { t?: (key: string, options?: Record<string, unknown>) => unknown } },
  value: unknown,
  fallback: string,
): string {
  if (typeof value !== 'string') return stringifyLabel(value, fallback);
  const match = value.match(TEMPLATE_RE);
  if (!match) return value || fallback;
  const key = match[2];
  let options: Record<string, unknown> | undefined;
  if (match[3]) {
    try {
      options = JSON.parse(match[3].replace(/(\w+):/g, '"$1":').replace(/'/g, '"'));
    } catch {
      options = undefined;
    }
  }
  const translated = app?.i18n?.t?.(key, options);
  return stringifyLabel(translated, fallback);
}

function isRenderablePage(page: PluginSettingEntry | undefined): boolean {
  if (!page) return false;
  if (page.hidden || page.key?.includes(':')) return false;
  return Boolean(page.Component || page.componentLoader);
}

/**
 * Collect the embeddable settings tabs for a given top-level settings menu key,
 * using the v2 flat `pluginSettingsManager.getList()` snapshot.
 */
export function collectEmbeddablePluginTabs(
  app: {
    pluginSettingsManager: PluginSettingsLookupManager & {
      get: (name: string) => PluginSettingEntry | undefined;
      getSetting?: (name: string) => { children?: Record<string, unknown> } | undefined;
    };
    i18n?: { t?: (key: string, options?: Record<string, unknown>) => unknown };
  },
  pluginName?: string,
): EmbedSettingsTabOption[] {
  const resolvedPluginName = resolvePluginSettingsName(app.pluginSettingsManager, pluginName);
  if (!resolvedPluginName || !app.pluginSettingsManager.has(resolvedPluginName)) return [];
  const setting = app.pluginSettingsManager.get(resolvedPluginName);
  if (!setting || setting.hidden) return [];

  const children = Array.isArray(setting.children) ? setting.children.filter(isRenderablePage) : [];
  if (children.length > 0) {
    return children.map((child: PluginSettingEntry) => ({
      value: child.name || `${setting.name}.${child.key}`,
      label: compileLabel(app, child.title || child.label, child.key || child.name),
      componentLoader: child.componentLoader,
      Component: child.Component,
    }));
  }

  const rawChildren = app.pluginSettingsManager.getSetting?.(resolvedPluginName)?.children;
  if (!Array.isArray(setting.children) && !Object.keys(rawChildren || {}).length && isRenderablePage(setting)) {
    return [
      {
        value: setting.name,
        label: compileLabel(app, setting.title || setting.label, setting.name),
        componentLoader: setting.componentLoader,
        Component: setting.Component,
      },
    ];
  }

  return [];
}

/**
 * Collect all top-level settings menus that expose at least one embeddable tab.
 */
export function collectEmbeddablePlugins(app: {
  pluginSettingsManager: PluginSettingsLookupManager & {
    getList?: () => PluginSettingEntry[];
    get: (name: string) => PluginSettingEntry | undefined;
  };
  i18n?: { t?: (key: string, options?: Record<string, unknown>) => unknown };
}): EmbedSettingsPluginOption[] {
  const list = app.pluginSettingsManager.getList?.() || [];
  const results: EmbedSettingsPluginOption[] = [];
  for (const setting of list) {
    const key = setting.name;
    if (!key || key.includes(':')) continue;
    if (collectEmbeddablePluginTabs(app, key).length === 0) continue;
    results.push({ value: key, label: compileLabel(app, setting.title || setting.label, key) });
  }
  return results.sort((a, b) => a.label.localeCompare(b.label));
}

export function normalizeAllowedRecords(data: unknown): AllowedPluginRecord[] {
  const responseData = data as
    | { data?: { data?: AllowedPluginRecord[] } | AllowedPluginRecord[] }
    | AllowedPluginRecord[]
    | undefined;
  let records: unknown;
  if (Array.isArray(responseData)) {
    records = responseData;
  } else if (responseData && typeof responseData === 'object' && 'data' in responseData) {
    const inner = responseData.data;
    if (Array.isArray(inner)) {
      records = inner;
    } else if (inner && typeof inner === 'object' && 'data' in inner) {
      records = (inner as { data: AllowedPluginRecord[] }).data;
    }
  }
  return Array.isArray(records) ? records : [];
}

export function useEnabledEmbedSettingsPluginOptions(): EmbedSettingsPluginOptionsResult {
  const app = useApp();
  const api = app.apiClient;
  const acl = useACLContext();
  // FlowSettings dialogs can render outside the V1 ACL provider while retaining the checked app ACL.
  const hasAclContext = Boolean(acl && ('data' in acl || 'loading' in acl || 'error' in acl));
  const appAclRole = app.context?.acl?.data?.role;
  const aclRole =
    !acl?.error && (hasAclContext ? acl?.data?.data?.role : appAclRole === api.auth?.role ? appAclRole : undefined);
  const [records, setRecords] = useState<AllowedPluginRecord[] | null>(null);
  const [version, setVersion] = useState(0);
  const requestVersion = useRef(0);
  const enabledRetryCountRef = useRef(0);
  const aclNeedsRecoveryRef = useRef(false);
  const aclRetryCountRef = useRef(0);
  const aclRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearAclRetryTimer = useCallback(() => {
    if (aclRetryTimerRef.current) {
      clearTimeout(aclRetryTimerRef.current);
      aclRetryTimerRef.current = null;
    }
  }, []);

  const triggerAclRecheck = useCallback(() => {
    if (typeof acl?.refresh === 'function') {
      Promise.resolve(acl.refresh()).catch(() => undefined);
      return;
    }
    if (typeof api.request === 'function') {
      Promise.resolve(api.request({ url: 'roles:check', skipNotify: true, skipAuth: true })).catch(() => undefined);
    }
  }, [acl, api]);

  const handleTransientRolesError = useCallback(() => {
    aclNeedsRecoveryRef.current = true;
    if (aclRetryCountRef.current >= MAX_TRANSIENT_RETRIES || aclRetryTimerRef.current) return;
    const delay = BASE_RETRY_DELAY_MS * 2 ** aclRetryCountRef.current;
    aclRetryCountRef.current += 1;
    aclRetryTimerRef.current = setTimeout(() => {
      aclRetryTimerRef.current = null;
      triggerAclRecheck();
    }, delay);
  }, [triggerAclRecheck]);

  const { valid: aclValid } = useRolesCheckRefresh(api, handleTransientRolesError);

  useEffect(() => {
    if (aclValid) {
      aclNeedsRecoveryRef.current = false;
      aclRetryCountRef.current = 0;
      clearAclRetryTimer();
    }
  }, [aclValid, clearAclRetryTimer]);

  useEffect(() => {
    return () => {
      clearAclRetryTimer();
    };
  }, [clearAclRetryTimer]);

  useEffect(() => {
    const refresh = () => {
      enabledRetryCountRef.current = 0;
      requestVersion.current += 1;
      setRecords(null);
      setVersion((value) => value + 1);
    };
    const refreshAndRecover = () => {
      enabledRetryCountRef.current = 0;
      requestVersion.current += 1;
      setVersion((value) => value + 1);
      if (aclNeedsRecoveryRef.current || (acl?.error && isTransientRequestError(acl.error))) {
        aclRetryCountRef.current = 0;
        clearAclRetryTimer();
        triggerAclRecheck();
      }
    };
    const ws = (app as { ws?: WsEventSource }).ws;
    window.addEventListener('embed-settings:changed', refresh);
    window.addEventListener('focus', refreshAndRecover);
    window.addEventListener('online', refreshAndRecover);
    app.eventBus?.addEventListener('auth:roleChanged', refresh);
    app.eventBus?.addEventListener('auth:tokenChanged', refresh);
    ws?.on?.('open', refreshAndRecover);
    return () => {
      window.removeEventListener('embed-settings:changed', refresh);
      window.removeEventListener('focus', refreshAndRecover);
      window.removeEventListener('online', refreshAndRecover);
      app.eventBus?.removeEventListener('auth:roleChanged', refresh);
      app.eventBus?.removeEventListener('auth:tokenChanged', refresh);
      ws?.off?.('open', refreshAndRecover);
    };
  }, [acl?.error, app, clearAclRetryTimer, triggerAclRecheck]);

  useEffect(() => {
    const controller = new AbortController();
    const requestId = ++requestVersion.current;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    api
      .request({
        url: 'embedSettings:enabled',
        signal: controller.signal,
      })
      .then(({ data }: { data: unknown }) => {
        if (!controller.signal.aborted && requestId === requestVersion.current) {
          enabledRetryCountRef.current = 0;
          setRecords(normalizeAllowedRecords(data));
        }
      })
      .catch((err: unknown) => {
        if (
          !controller.signal.aborted &&
          requestId === requestVersion.current &&
          !(err instanceof DOMException && err.name === 'AbortError')
        ) {
          setRecords([]);
          if (isTransientRequestError(err) && enabledRetryCountRef.current < MAX_TRANSIENT_RETRIES) {
            const delay = BASE_RETRY_DELAY_MS * 2 ** enabledRetryCountRef.current;
            enabledRetryCountRef.current += 1;
            retryTimer = setTimeout(() => {
              if (!controller.signal.aborted) {
                setVersion((value) => value + 1);
              }
            }, delay);
          }
        }
      });
    return () => {
      controller.abort();
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
    };
  }, [api, version]);

  let options: EmbedSettingsPluginOption[] = [];
  if (records && aclValid && aclRole) {
    const allowedTitles = new Map<string, string>();
    for (const record of records) {
      allowedTitles.set(record.pluginName, record.title);
      const resolved = resolvePluginSettingsName(app.pluginSettingsManager, record.pluginName);
      if (resolved && !allowedTitles.has(resolved)) {
        allowedTitles.set(resolved, record.title);
      }
    }
    options = collectEmbeddablePlugins(app)
      .filter((option) => allowedTitles.has(option.value))
      .map((option) => ({
        ...option,
        label: stringifyLabel(allowedTitles.get(option.value), option.label),
      }));
  }

  return {
    loading: records === null || !!acl?.loading,
    options,
  };
}

export const EmbedSettingsPluginSelect: React.FC<{
  value?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  [key: string]: unknown;
}> = (props) => {
  const app = useApp();
  const { loading, options } = useEnabledEmbedSettingsPluginOptions();
  const resolvedValue = (() => {
    if (!props.value || options.some((option) => option.value === props.value)) {
      return props.value;
    }
    const candidate = resolvePluginSettingsName(app.pluginSettingsManager, props.value);
    return candidate && options.some((option) => option.value === candidate) ? candidate : props.value;
  })();

  return (
    <Select
      {...props}
      value={resolvedValue}
      options={options}
      loading={loading}
      disabled={loading || props.disabled}
      showSearch
      optionFilterProp="label"
    />
  );
};
