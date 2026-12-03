/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ColumnWidthOutlined } from '@ant-design/icons';
import { css, cx } from '@emotion/css';
import { defaultTheme, useApp, useGlobalTheme } from '@nocobase/client-v2';
import { createStyles } from '../../theme-compat';
import { error } from '@nocobase/utils/client';
import { Button, ConfigProvider, Input, Segmented, Space, Switch, message } from 'antd';
import antdEnUs from 'antd/locale/en_US';
import antdViVN from 'antd/locale/vi_VN';
import antdZhCN from 'antd/locale/zh_CN';
import React, { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import {
  dispatchThemeRefresh,
  invalidateThemesCache,
  isSameThemeId,
  normalizeTheme,
  serializeTheme,
  THEME_STORAGE_KEY,
  type ThemeItem,
} from '../../../client-v2/themeApi';
import {
  clampDrawerWidth,
  DRAWER_WIDTH_PRESETS,
  getStoredDrawerWidth,
  matchDrawerWidthPreset,
  setStoredDrawerWidth,
  type DrawerWidthPreset,
} from '../../../client-v2/utils/drawerWidth';
import type { ThemeConfig, ThemeId } from '../../../types';
import { ThemeEditor, enUS, zhCN } from '../../antd-token-previewer';
import { useUpdateThemeSettings } from '../../hooks/useUpdateThemeSettings';
import { useTranslation } from '../../locale';
import { changeAlgorithmFromFunctionToString } from '../../utils/changeAlgorithmFromFunctionToString';
import { useThemeId } from '../InitializeTheme';
import { useThemeEditorContext } from '../ThemeEditorProvider';
import { useThemeListContext } from '../ThemeListProvider';

const useStyle = createStyles(({ token }) => ({
  wrapper: css({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minWidth: 0,
    backgroundColor: '#fff',
  }),
  resizeHandle: css({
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
  }),
  header: css({
    width: '100%',
    height: 52,
    padding: '0 14px',
    flex: 'none',
    borderBottom: '1px solid #F0F0F0',
    backgroundColor: '#fff',

    '> .ant-space-item:first-child': {
      flex: 1,
    },
  }),
  subToolbar: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 14px',
    flex: 'none',
    borderBottom: '1px solid #F0F0F0',
    backgroundColor: '#FAFAFA',
    flexWrap: 'wrap',
  }),
  editorBody: css({
    flex: '1 1 0',
    minHeight: 0,
    minWidth: 0,
    width: '100%',
  }),
  errorPlaceholder: css({
    '&::placeholder': {
      color: token.colorErrorText,
    },
  }),
}));

const CustomTheme = ({
  onThemeChange,
  onWidthChange,
}: {
  onThemeChange?: (theme: ThemeConfig) => void;
  onWidthChange?: (width: number) => void;
}) => {
  const { styles, theme: token } = useStyle();
  const {
    theme: globalTheme,
    setTheme: setGlobalTheme,
    setCurrentSettingTheme,
    getCurrentSettingTheme,
    setCurrentEditingTheme,
    getCurrentEditingTheme,
  } = useGlobalTheme();
  const [theme, setTheme] = useState<ThemeConfig>(globalTheme);
  const { setOpen } = useThemeEditorContext();
  const { t, i18n } = useTranslation();
  const { refresh } = useThemeListContext();
  const { currentThemeId } = useThemeId();
  const api = useApp().apiClient;
  const editingItem = getCurrentEditingTheme() as unknown as ThemeItem | null;
  const editingKey = editingItem ? String(editingItem.id) : 'new';
  const [themeName, setThemeName] = useState<string>(editingItem?.config?.name ?? globalTheme?.name ?? '');
  const globalThemeRef = useRef(globalTheme);
  globalThemeRef.current = globalTheme;
  const [loading, setLoading] = useState(false);
  const { updateUserThemeSettings } = useUpdateThemeSettings();
  const [themeNameStatus, setThemeNameStatus] = useState<'' | 'error' | 'warning'>();
  const [livePreview, setLivePreview] = useState(true);
  const [panelWidth, setPanelWidth] = useState<number>(() => getStoredDrawerWidth());
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const currentEditing = getCurrentEditingTheme() as unknown as ThemeItem | null;
    setTheme(currentEditing?.config ? normalizeTheme(currentEditing.config, defaultTheme) : globalThemeRef.current);
    setThemeName(currentEditing?.config?.name ?? globalThemeRef.current?.name ?? '');
    setThemeNameStatus('');
  }, [editingKey, getCurrentEditingTheme]);

  useEffect(() => {
    onWidthChange?.(panelWidth);
  }, [onWidthChange, panelWidth]);

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
      }
    };
  }, []);

  const commitWidth = useCallback(
    (nextWidth: number) => {
      const saved = setStoredDrawerWidth(nextWidth);
      setPanelWidth(saved);
      onWidthChange?.(saved);
    },
    [onWidthChange],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = panelWidth;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = startX - moveEvent.clientX;
        onWidthChange?.(clampDrawerWidth(startWidth + delta));
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        commitWidth(startWidth + (startX - upEvent.clientX));
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
    },
    [commitWidth, onWidthChange, panelWidth],
  );

  const schedulePreview = useCallback(
    (nextConfig: ThemeConfig) => {
      if (!livePreview) return;
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
      }
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null;
        startTransition(() => {
          onThemeChange?.(normalizeTheme(nextConfig, defaultTheme));
        });
      }, 150);
    },
    [livePreview, onThemeChange],
  );

  const handleToggleLivePreview = useCallback(
    (checked: boolean) => {
      setLivePreview(checked);
      if (previewTimerRef.current !== null) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      startTransition(() => {
        onThemeChange?.(normalizeTheme(checked ? theme : getCurrentSettingTheme() || defaultTheme, defaultTheme));
      });
    },
    [getCurrentSettingTheme, onThemeChange, theme],
  );

  const lang = i18n.language;

  const handleSave = async () => {
    const trimmedName = themeName.trim();
    if (!trimmedName) {
      setThemeNameStatus('error');
      return;
    }

    setLoading(true);

    const currentEditing = getCurrentEditingTheme() as unknown as ThemeItem | null;
    if (currentEditing) {
      const nextConfig = {
        ...changeAlgorithmFromFunctionToString(theme),
        name: trimmedName,
      };
      try {
        await api.request({
          url: `antdStyleThemeConfig:update/${currentEditing.id}`,
          method: 'POST',
          data: {
            config: nextConfig,
          },
        });
        invalidateThemesCache(api);
        if (isSameThemeId(currentEditing.id, currentThemeId)) {
          const normalized = normalizeTheme({ ...theme, name: trimmedName }, defaultTheme);
          setGlobalTheme(normalized);
          api.auth.setOption(THEME_STORAGE_KEY, serializeTheme({ ...currentEditing, config: normalized }));
        } else {
          setGlobalTheme(getCurrentSettingTheme() || defaultTheme);
        }
        dispatchThemeRefresh({
          themeId: isSameThemeId(currentEditing.id, currentThemeId) ? currentEditing.id : undefined,
        });
        refresh?.();
        message.success(t('Saved successfully'));
        setCurrentSettingTheme(null);
        setCurrentEditingTheme(null as unknown as Parameters<typeof setCurrentEditingTheme>[0]);
        setOpen(false);
      } catch (err) {
        error(err);
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      const data = await api.request<{ data: { id: ThemeId } }>({
        url: 'antdStyleThemeConfig:create',
        method: 'POST',
        data: {
          config: {
            ...changeAlgorithmFromFunctionToString(theme),
            name: trimmedName,
          },
          optional: true,
          isBuiltIn: false,
        },
      });
      const createdId = data?.data?.data?.id ?? null;
      await updateUserThemeSettings(createdId);
      refresh?.();
      message.success(t('Saved successfully'));
      setCurrentSettingTheme(null);
      setCurrentEditingTheme(null as unknown as Parameters<typeof setCurrentEditingTheme>[0]);
      setOpen(false);
    } catch (err) {
      error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setOpen(false);
    setGlobalTheme(getCurrentSettingTheme() || defaultTheme);
    setCurrentSettingTheme(null);
    setCurrentEditingTheme(null as unknown as Parameters<typeof setCurrentEditingTheme>[0]);
  };

  const handleThemeNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setThemeNameStatus(e.target.value.trim() ? '' : 'error');
    setThemeName(e.target.value);
  };

  const activePreset = matchDrawerWidthPreset(panelWidth);
  const antdLocale = lang === 'zh-CN' ? antdZhCN : lang === 'vi-VN' ? antdViVN : antdEnUs;

  return (
    <ConfigProvider theme={{ inherit: false }} locale={antdLocale}>
      <div className={styles.wrapper} style={{ width: panelWidth, maxWidth: '90vw' }}>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Resize theme editor panel')}
          tabIndex={0}
          className={styles.resizeHandle}
          onPointerDown={handleResizePointerDown}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              commitWidth(panelWidth + 40);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              commitWidth(panelWidth - 40);
            }
          }}
        />
        <Space className={styles.header}>
          <Input
            className={cx({ [styles.errorPlaceholder]: themeNameStatus === 'error' })}
            status={themeNameStatus}
            placeholder={t('Please set a name for this theme')}
            aria-label={t('Please set a name for this theme')}
            value={themeName}
            onChange={handleThemeNameChange}
            onPressEnter={handleSave}
          />
          <Button type="default" onClick={handleClose}>
            {t('Close')}
          </Button>
          <Button loading={loading} type="primary" onClick={handleSave}>
            {t('Save')}
          </Button>
        </Space>
        <div className={styles.subToolbar}>
          <Space size={6} align="center">
            <ColumnWidthOutlined style={{ color: token.colorTextSecondary, fontSize: 13 }} />
            <span style={{ fontSize: 12, color: token.colorTextSecondary }}>{t('Panel width')}:</span>
            <Segmented
              size="small"
              aria-label={t('Panel width')}
              value={activePreset ?? 'wide'}
              onChange={(val) => commitWidth(DRAWER_WIDTH_PRESETS[val as DrawerWidthPreset])}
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
        <div className={styles.editorBody}>
          <ThemeEditor
            theme={{ name: 'Custom Theme', key: 'test', config: theme }}
            style={{ height: '100%', width: '100%' }}
            embedded
            onThemeChange={(newTheme) => {
              setTheme(newTheme.config);
              schedulePreview(newTheme.config);
            }}
            locale={lang === 'zh-CN' ? zhCN : enUS}
          />
        </div>
      </div>
    </ConfigProvider>
  );
};

export default CustomTheme;
