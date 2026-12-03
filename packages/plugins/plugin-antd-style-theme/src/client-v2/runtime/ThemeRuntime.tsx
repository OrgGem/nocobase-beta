// SPDX-License-Identifier: Apache-2.0

import { defaultTheme, useGlobalTheme } from '@nocobase/client-v2';
import { useFlowContext } from '@nocobase/flow-engine';
import { error } from '@nocobase/utils/client';
import React, { useEffect, useRef } from 'react';
import { LoginThemeProvider } from '../../client/components/LoginThemeProvider';
import type { ThemeId } from '../../types';
import {
  ANTD_STYLE_THEME_REFRESH_EVENT,
  deserializeTheme,
  getEffectiveTheme,
  getUserThemeId,
  listThemes,
  normalizeTheme,
  serializeTheme,
  THEME_STORAGE_KEY,
  type ThemeItem,
  type ThemeRefreshEventDetail,
} from '../themeApi';

export default function ThemeRuntime() {
  const ctx = useFlowContext();
  const { setTheme, getCurrentEditingTheme, getCurrentSettingTheme } = useGlobalTheme();
  const storageApplied = useRef(false);
  const userId = ctx.user?.id;
  const themeId = getUserThemeId(ctx.user);
  const getEditingRef = useRef(getCurrentEditingTheme);
  const getSettingRef = useRef(getCurrentSettingTheme);
  getEditingRef.current = getCurrentEditingTheme;
  getSettingRef.current = getCurrentSettingTheme;

  useEffect(() => {
    if (storageApplied.current) return;
    storageApplied.current = true;
    const cached = ctx.api.auth.getOption(THEME_STORAGE_KEY);
    if (!cached) return;
    try {
      setTheme(normalizeTheme(deserializeTheme(JSON.parse(cached)).config, defaultTheme));
    } catch (err) {
      error(err);
    }
  }, [ctx.api.auth, setTheme]);

  useEffect(() => {
    let cancelled = false;

    const applyTheme = async (overrideDetail?: ThemeRefreshEventDetail) => {
      try {
        const items: ThemeItem[] = overrideDetail?.themes ?? (await listThemes(ctx.api));
        if (cancelled) return;
        const resolvedId: ThemeId | undefined =
          overrideDetail && 'themeId' in overrideDetail
            ? overrideDetail.themeId ?? undefined
            : getUserThemeId(ctx.user);
        const selected = getEffectiveTheme(items, resolvedId);
        const normalized = normalizeTheme(selected?.config || null, defaultTheme);
        ctx.api.auth.setOption(THEME_STORAGE_KEY, selected?.config ? serializeTheme(selected) : null);

        const isActivelyEditing = Boolean(getEditingRef.current?.() || getSettingRef.current?.());
        if (!isActivelyEditing) {
          setTheme(normalized);
        }
      } catch (err) {
        error(err);
      }
    };

    const handleRefresh = (event: Event) => {
      const detail = event instanceof CustomEvent ? (event.detail as ThemeRefreshEventDetail | undefined) : undefined;
      applyTheme(detail);
    };

    applyTheme();
    window.addEventListener(ANTD_STYLE_THEME_REFRESH_EVENT, handleRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener(ANTD_STYLE_THEME_REFRESH_EVENT, handleRefresh);
    };
  }, [ctx.api, ctx.user, userId, themeId, setTheme]);

  return <LoginThemeProvider />;
}
