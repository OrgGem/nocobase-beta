// SPDX-License-Identifier: Apache-2.0

import { ColumnWidthOutlined } from '@ant-design/icons';
import { css, cx } from '@emotion/css';
import { defaultTheme, useGlobalTheme } from '@nocobase/client-v2';
import { useFlowContext } from '@nocobase/flow-engine';
import { error } from '@nocobase/utils/client';
import { App, Button, ConfigProvider, Input, Segmented, Space, Switch, theme as antdTheme } from 'antd';
import antdEnUs from 'antd/locale/en_US';
import antdViVN from 'antd/locale/vi_VN';
import antdZhCN from 'antd/locale/zh_CN';
import React, { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ThemeEditor, enUS, zhCN } from '../../client/antd-token-previewer';
import { useTranslation } from '../../client/locale';
import { changeAlgorithmFromFunctionToString } from '../../client/utils/changeAlgorithmFromFunctionToString';
import type { ThemeConfig, ThemeId } from '../../types';
import {
  deserializeTheme,
  dispatchThemeRefresh,
  getEffectiveTheme,
  getUserThemeId,
  invalidateThemesCache,
  isSameThemeId,
  listThemes,
  normalizeTheme,
  serializeTheme,
  setUserThemeIdInMemory,
  THEME_STORAGE_KEY,
  updateUserTheme,
  type StoredThemeItem,
  type ThemeItem,
} from '../themeApi';
import {
  clampDrawerWidth,
  DRAWER_WIDTH_PRESETS,
  getStoredDrawerWidth,
  matchDrawerWidthPreset,
  MIN_DRAWER_WIDTH,
  setStoredDrawerWidth,
  type DrawerWidthPreset,
} from '../utils/drawerWidth';

export interface EmbedViewHandle {
  Header?: React.ComponentType<{
    title?: React.ReactNode;
    extra?: React.ReactNode;
  }>;
  close?: (result?: unknown, force?: boolean) => Promise<boolean | void> | boolean | void;
  beforeClose?: (payload?: unknown) => Promise<boolean> | boolean;
}

export interface ThemeEditorPanelProps {
  view?: EmbedViewHandle;
  embedTarget?: HTMLElement | null;
  onCloseFallback?: () => void;
  onWidthChange?: (width: number) => void;
  refresh?: () => void;
  onSaved?: (item: ThemeItem, isNew: boolean) => void;
  editingTheme: ThemeItem | null;
  initialTheme: ThemeConfig;
  settingTheme: ThemeConfig;
}

const panelWrapperClass = css({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  backgroundColor: '#fff',
});

const resizeHandleClass = css({
  position: 'absolute',
  top: 0,
  bottom: 0,
  left: 0,
  width: 6,
  zIndex: 20,
  cursor: 'col-resize',
  backgroundColor: 'transparent',
  transition: 'background-color 0.15s ease',
  '&:hover, &:focus-visible': {
    backgroundColor: 'rgba(22, 119, 255, 0.35)',
    outline: 'none',
  },
});

const subToolbarClass = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '6px 12px',
  flex: 'none',
  borderBottom: '1px solid #f0f0f0',
  backgroundColor: '#fafafa',
  flexWrap: 'wrap',
});

const fallbackHeaderClass = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '8px 12px',
  flex: 'none',
  borderBottom: '1px solid #f0f0f0',
  backgroundColor: '#fff',
});

const editorBodyClass = css({
  flex: '1 1 0',
  minHeight: 0,
  minWidth: 0,
  width: '100%',
});

export function applyEmbedTargetWidth(target: HTMLElement | null | undefined, width: number): void {
  if (!target) return;
  const clamped = clampDrawerWidth(width);
  target.style.width = `${clamped}px`;
  target.style.minWidth = `${MIN_DRAWER_WIDTH}px`;
  target.style.maxWidth = '92vw';
}

const ThemeEditorPanel: React.FC<ThemeEditorPanelProps> = (props) => {
  const {
    view,
    embedTarget,
    onCloseFallback,
    onWidthChange,
    refresh,
    onSaved,
    editingTheme,
    initialTheme,
    settingTheme,
  } = props;
  const ctx = useFlowContext();
  const { t, i18n } = useTranslation();
  const { token } = antdTheme.useToken();
  const { message } = App.useApp();
  const {
    theme: globalTheme,
    setTheme: setGlobalTheme,
    setCurrentSettingTheme,
    setCurrentEditingTheme,
  } = useGlobalTheme();

  const editingThemeRef = useRef<ThemeItem | null>(editingTheme || null);
  const settingThemeRef = useRef<ThemeConfig>(settingTheme || defaultTheme);
  const [theme, setTheme] = useState<ThemeConfig>(initialTheme || globalTheme);
  const [themeName, setThemeName] = useState<string>(
    editingThemeRef.current?.config?.name || initialTheme?.name || globalTheme?.name || '',
  );
  const [loading, setLoading] = useState(false);
  const [themeNameStatus, setThemeNameStatus] = useState<'' | 'error' | 'warning'>();
  const [livePreview, setLivePreview] = useState(true);
  const [panelWidth, setPanelWidth] = useState<number>(() => getStoredDrawerWidth());
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lang = ctx.i18n?.language || i18n.language;
  const Header = view?.Header;

  const errorPlaceholderClassName = css({
    '&::placeholder': {
      color: token.colorErrorText,
    },
  });

  useLayoutEffect(() => {
    setCurrentSettingTheme(settingThemeRef.current);
    setCurrentEditingTheme(editingThemeRef.current as unknown as Parameters<typeof setCurrentEditingTheme>[0]);
    setGlobalTheme(normalizeTheme(initialTheme, defaultTheme));
  }, [initialTheme, setCurrentEditingTheme, setCurrentSettingTheme, setGlobalTheme]);

  useEffect(() => {
    applyEmbedTargetWidth(embedTarget, panelWidth);
  }, [embedTarget, panelWidth]);

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
      }
    };
  }, []);

  const restoreTheme = useCallback(() => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setGlobalTheme(normalizeTheme(settingThemeRef.current, defaultTheme));
    setCurrentSettingTheme(null);
    setCurrentEditingTheme(null as unknown as Parameters<typeof setCurrentEditingTheme>[0]);
  }, [setCurrentEditingTheme, setCurrentSettingTheme, setGlobalTheme]);

  const closeEditor = useCallback(async () => {
    restoreTheme();
    if (view?.close) {
      await view.close(undefined, true);
    } else {
      onCloseFallback?.();
    }
  }, [onCloseFallback, restoreTheme, view]);

  useEffect(() => {
    if (!view) return;
    const previousBeforeClose = view.beforeClose;
    const beforeClose = async (payload?: unknown) => {
      restoreTheme();
      const result = await previousBeforeClose?.(payload);
      return result !== false;
    };

    view.beforeClose = beforeClose;

    return () => {
      if (view.beforeClose === beforeClose) {
        view.beforeClose = previousBeforeClose;
      }
    };
  }, [restoreTheme, view]);

  const scheduleGlobalPreview = useCallback(
    (nextConfig: ThemeConfig) => {
      if (!livePreview) return;
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
      }
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null;
        startTransition(() => {
          setGlobalTheme(normalizeTheme(nextConfig, defaultTheme));
        });
      }, 150);
    },
    [livePreview, setGlobalTheme],
  );

  const handleToggleLivePreview = useCallback(
    (checked: boolean) => {
      setLivePreview(checked);
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      startTransition(() => {
        setGlobalTheme(normalizeTheme(checked ? theme : settingThemeRef.current, defaultTheme));
      });
    },
    [setGlobalTheme, theme],
  );

  const commitWidth = useCallback(
    (nextWidth: number) => {
      const saved = setStoredDrawerWidth(nextWidth);
      setPanelWidth(saved);
      applyEmbedTargetWidth(embedTarget, saved);
      onWidthChange?.(saved);
    },
    [embedTarget, onWidthChange],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = panelWidth;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = startX - moveEvent.clientX;
        const nextWidth = clampDrawerWidth(startWidth + delta);
        applyEmbedTargetWidth(embedTarget, nextWidth);
        onWidthChange?.(nextWidth);
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        const delta = startX - upEvent.clientX;
        commitWidth(startWidth + delta);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
    },
    [commitWidth, embedTarget, onWidthChange, panelWidth],
  );

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        commitWidth(panelWidth + 40);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        commitWidth(panelWidth - 40);
      }
    },
    [commitWidth, panelWidth],
  );

  const handleThemeNameChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const nextName = event.target.value;
    setThemeNameStatus(nextName.trim() ? '' : 'error');
    setThemeName(nextName);
  }, []);

  const handleSave = useCallback(async () => {
    const trimmedName = themeName.trim();
    if (!trimmedName) {
      setThemeNameStatus('error');
      return;
    }

    setLoading(true);

    const serializedConfig = {
      ...(changeAlgorithmFromFunctionToString(theme) || {}),
      name: trimmedName,
    };
    const normalizedNextConfig = normalizeTheme({ ...theme, name: trimmedName }, defaultTheme);

    const currentEditing = editingThemeRef.current;
    if (currentEditing) {
      try {
        const themes = await listThemes(ctx.api);
        const effectiveActive = getEffectiveTheme(themes, getUserThemeId(ctx.user));
        const isEditingActive = isSameThemeId(currentEditing.id, effectiveActive?.id);

        await ctx.api.request({
          url: `antdStyleThemeConfig:update/${currentEditing.id}`,
          method: 'POST',
          data: {
            config: serializedConfig,
          },
        });

        const updatedItem: ThemeItem = {
          ...currentEditing,
          config: { ...theme, name: trimmedName },
        };

        invalidateThemesCache(ctx.api);
        if (isEditingActive) {
          settingThemeRef.current = normalizedNextConfig;
          ctx.api.auth.setOption(THEME_STORAGE_KEY, serializeTheme({ ...updatedItem, config: normalizedNextConfig }));
        }
        onSaved?.(updatedItem, false);
        refresh?.();
        message.success(t('Saved successfully'));
        await closeEditor();
        if (isEditingActive) {
          dispatchThemeRefresh({ themeId: currentEditing.id }, ctx.app?.eventBus);
        }
      } catch (err) {
        error(err);
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      const response = await ctx.api.request<{ data: StoredThemeItem & { id: ThemeId } }>({
        url: 'antdStyleThemeConfig:create',
        method: 'POST',
        data: {
          config: serializedConfig,
          optional: true,
          isBuiltIn: false,
        },
      });
      const createdRaw = response?.data?.data;
      const createdId = createdRaw?.id ?? null;

      if (createdId !== null) {
        await updateUserTheme(ctx.api, createdId);
        setUserThemeIdInMemory(ctx.user, createdId);
      }

      const createdItem: ThemeItem = createdRaw
        ? deserializeTheme({
            ...createdRaw,
            config: serializedConfig,
            optional: true,
            isBuiltIn: false,
          })
        : {
            id: createdId ?? trimmedName,
            config: normalizedNextConfig,
            optional: true,
            isBuiltIn: false,
          };

      settingThemeRef.current = normalizedNextConfig;
      invalidateThemesCache(ctx.api);
      ctx.api.auth.setOption(THEME_STORAGE_KEY, serializeTheme({ ...createdItem, config: normalizedNextConfig }));
      onSaved?.(createdItem, true);
      refresh?.();
      message.success(t('Saved successfully'));
      await closeEditor();
      dispatchThemeRefresh({ themeId: createdId }, ctx.app?.eventBus);
    } catch (err) {
      error(err);
    } finally {
      setLoading(false);
    }
  }, [closeEditor, ctx.api, ctx.app?.eventBus, ctx.user, message, onSaved, refresh, t, theme, themeName]);

  const activePreset = matchDrawerWidthPreset(panelWidth);
  const antdLocale = lang === 'zh-CN' ? antdZhCN : lang === 'vi-VN' ? antdViVN : antdEnUs;

  const nameAndSaveControls = (
    <Space size={8}>
      <Input
        className={cx({ [errorPlaceholderClassName]: themeNameStatus === 'error' })}
        status={themeNameStatus}
        placeholder={t('Please set a name for this theme')}
        aria-label={t('Please set a name for this theme')}
        value={themeName}
        onChange={handleThemeNameChange}
        onPressEnter={handleSave}
        style={{ width: 200 }}
      />
      {!Header && (
        <Button type="default" onClick={closeEditor}>
          {t('Close')}
        </Button>
      )}
      <Button loading={loading} type="primary" onClick={handleSave}>
        {t('Save')}
      </Button>
    </Space>
  );

  return (
    <ConfigProvider theme={{ inherit: false }} locale={antdLocale}>
      {Header ? (
        <Header title={editingThemeRef.current ? t('Edit') : t('Add new theme')} extra={nameAndSaveControls} />
      ) : null}
      <div className={panelWrapperClass}>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Resize theme editor panel')}
          tabIndex={0}
          className={resizeHandleClass}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
        />

        {!Header && (
          <div className={fallbackHeaderClass}>
            <span style={{ fontWeight: 600 }}>{editingThemeRef.current ? t('Edit') : t('Add new theme')}</span>
            {nameAndSaveControls}
          </div>
        )}

        <div className={subToolbarClass}>
          <Space size={6} align="center">
            <ColumnWidthOutlined style={{ color: token.colorTextSecondary, fontSize: 13 }} />
            <span style={{ fontSize: 12, color: token.colorTextSecondary }}>{t('Panel width')}:</span>
            <Segmented
              size="small"
              aria-label={t('Panel width')}
              value={activePreset ?? 'wide'}
              onChange={(val) => {
                const preset = val as DrawerWidthPreset;
                commitWidth(DRAWER_WIDTH_PRESETS[preset]);
              }}
              options={[
                { label: t('Compact width'), value: 'compact' },
                { label: t('Wide width'), value: 'wide' },
                { label: t('Extra wide width'), value: 'xl' },
              ]}
            />
          </Space>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
            <Switch size="small" checked={livePreview} onChange={handleToggleLivePreview} />
            <span>{t('Live preview')}</span>
          </label>
        </div>

        <div className={editorBodyClass}>
          <ThemeEditor
            theme={{ name: 'Custom Theme', key: 'custom', config: theme }}
            style={{ height: '100%', width: '100%' }}
            embedded
            onThemeChange={(nextTheme) => {
              setTheme(nextTheme.config);
              scheduleGlobalPreview(nextTheme.config);
            }}
            locale={lang === 'zh-CN' ? zhCN : enUS}
          />
        </div>
      </div>
    </ConfigProvider>
  );
};

ThemeEditorPanel.displayName = 'ThemeEditorPanel';

export default ThemeEditorPanel;
