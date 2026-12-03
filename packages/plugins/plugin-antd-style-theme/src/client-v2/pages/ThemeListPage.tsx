// SPDX-License-Identifier: Apache-2.0

import { CheckCircleOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, PlusOutlined } from '@ant-design/icons';
import { defaultTheme, useGlobalTheme } from '@nocobase/client-v2';
import { EMBED_REPLACING_DATA_KEY, GLOBAL_EMBED_CONTAINER_ID, useFlowContext } from '@nocobase/flow-engine';
import { error } from '@nocobase/utils/client';
import { useRequest } from 'ahooks';
import {
  App,
  Button,
  Card,
  ConfigProvider,
  Drawer,
  Dropdown,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  theme as antdTheme,
} from 'antd';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Primary } from '../../client/antd-token-previewer';
import { useTranslation } from '../../client/locale';
import type { ThemeConfig } from '../../types';
import ThemeEditorPanel, { applyEmbedTargetWidth, type EmbedViewHandle } from '../components/ThemeEditorPanel';
import {
  dispatchThemeRefresh,
  getEffectiveTheme,
  getUserThemeId,
  invalidateThemesCache,
  isSameThemeId,
  listThemes,
  normalizeTheme,
  setCachedThemes,
  setUserThemeIdInMemory,
  updateUserTheme,
  type ThemeItem,
} from '../themeApi';
import { getStoredDrawerWidth, MIN_DRAWER_WIDTH } from '../utils/drawerWidth';

export interface OpenThemeEditorOptions {
  editingTheme: ThemeItem | null;
  initialTheme: ThemeConfig;
  settingTheme: ThemeConfig;
}

const Overview: React.FC<{ theme: ThemeConfig }> = React.memo(({ theme }) => {
  const { token } = antdTheme.useToken();
  const isolatedTheme = useMemo(() => ({ ...theme, inherit: false }), [theme]);

  return (
    <ConfigProvider theme={isolatedTheme}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          pointerEvents: 'none',
          width: '100%',
          height: 129,
          borderRadius: token.borderRadiusLG,
          overflow: 'hidden',
          contain: 'layout style paint',
        }}
      >
        <Space
          style={{
            transform: 'scale(0.7) translate(0, 0)',
            transformOrigin: '0 0',
          }}
          size={0}
          align="start"
        >
          <Primary />
        </Space>
      </div>
    </ConfigProvider>
  );
});
Overview.displayName = 'Overview';

interface ThemeCardProps {
  item: ThemeItem;
  isCurrent: boolean;
  isDefault: boolean;
  isEditing: boolean;
  onEdit: (item: ThemeItem) => void;
  onApply: (item: ThemeItem) => Promise<void>;
  onDelete: (item: ThemeItem) => void;
  onSwitchOptional: (item: ThemeItem, checked: boolean) => Promise<void>;
  onSwitchDefault: (item: ThemeItem, checked: boolean) => Promise<void>;
}

const ThemeCard: React.FC<ThemeCardProps> = React.memo((props) => {
  const { item, isCurrent, isDefault, isEditing, onEdit, onApply, onDelete, onSwitchOptional, onSwitchDefault } = props;
  const { token } = antdTheme.useToken();
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  const colorSettings = (token as typeof token & { colorSettings?: string }).colorSettings || token.colorPrimary;

  const handleOptionalChange = useCallback(
    async (checked: boolean) => {
      setLoading(true);
      try {
        await onSwitchOptional(item, checked);
      } finally {
        setLoading(false);
      }
    },
    [item, onSwitchOptional],
  );

  const handleDefaultChange = useCallback(
    async (checked: boolean) => {
      setLoading(true);
      try {
        await onSwitchDefault(item, checked);
      } finally {
        setLoading(false);
      }
    },
    [item, onSwitchDefault],
  );

  const handleApplyClick = useCallback(async () => {
    if (isCurrent || !item.optional) return;
    setApplying(true);
    try {
      await onApply(item);
    } finally {
      setApplying(false);
    }
  }, [isCurrent, item, onApply]);

  const menu = useMemo(
    () => ({
      items: [
        {
          key: 'optional',
          label: (
            <Space
              style={{ width: '100%', justifyContent: 'space-between' }}
              align="center"
              size="middle"
              onClick={(event) => event.stopPropagation()}
            >
              <span>{t('User selectable')}</span>
              <Switch
                disabled={isDefault}
                style={{ transform: 'translateY(-2px)' }}
                checked={Boolean(item.optional)}
                size="small"
                loading={loading}
                onChange={handleOptionalChange}
              />
            </Space>
          ),
        },
        {
          key: 'system',
          label: (
            <Space
              style={{ width: '100%', justifyContent: 'space-between' }}
              align="center"
              size="middle"
              onClick={(event) => event.stopPropagation()}
            >
              <span>{t('Default theme')}</span>
              <Switch
                disabled={isDefault}
                style={{ transform: 'translateY(-2px)' }}
                checked={isDefault}
                size="small"
                loading={loading}
                onChange={handleDefaultChange}
              />
            </Space>
          ),
        },
      ],
    }),
    [handleDefaultChange, handleOptionalChange, isDefault, item.optional, loading, t],
  );

  const actions = useMemo(() => {
    const applyLabel = isCurrent ? t('Current') : t('Apply');
    return [
      <Tooltip key="apply" title={applyLabel}>
        <Button
          type="text"
          size="small"
          loading={applying}
          disabled={isCurrent || !item.optional}
          aria-label={applyLabel}
          style={isCurrent ? { color: token.colorPrimary } : undefined}
          icon={<CheckCircleOutlined />}
          onClick={handleApplyClick}
        />
      </Tooltip>,
      <Tooltip key="edit" title={t('Edit')}>
        <Button type="text" size="small" aria-label={t('Edit')} icon={<EditOutlined />} onClick={() => onEdit(item)} />
      </Tooltip>,
      <Tooltip key="delete" title={t('Delete theme')}>
        <Button
          type="text"
          size="small"
          disabled={isDefault}
          aria-label={t('Delete theme')}
          icon={<DeleteOutlined />}
          onClick={() => onDelete(item)}
        />
      </Tooltip>,
      <Dropdown key="ellipsis" menu={menu}>
        <Button type="text" size="small" aria-label={t('Theme settings')} icon={<EllipsisOutlined />} />
      </Dropdown>,
    ];
  }, [applying, handleApplyClick, isCurrent, isDefault, item, menu, onDelete, onEdit, t, token.colorPrimary]);

  const extra = useMemo(() => {
    if (!isDefault && !item.optional && !isCurrent) {
      return null;
    }
    const text = isCurrent
      ? t('Current')
      : isDefault
        ? t('Default')
        : item.optional
          ? t('Optional')
          : t('Non-optional');
    const color = isCurrent ? 'processing' : isDefault ? 'default' : item.optional ? 'success' : 'error';

    return (
      <Tag style={{ marginRight: 0 }} color={color}>
        {text}
      </Tag>
    );
  }, [isCurrent, isDefault, item.optional, t]);

  const cardStyle = useMemo<React.CSSProperties>(() => {
    const baseStyle: React.CSSProperties = {
      cursor: 'default',
      width: 240,
      height: 240,
      overflow: 'hidden',
    };
    if (isEditing) {
      return {
        ...baseStyle,
        outline: `2px solid ${colorSettings}`,
      };
    }
    return baseStyle;
  }, [colorSettings, isEditing]);

  return (
    <Card
      hoverable
      extra={extra}
      title={t(item.config?.name || '')}
      size="small"
      style={cardStyle}
      styles={{ header: { minHeight: 38 } }}
      actions={actions}
    >
      <Overview theme={item.config || defaultTheme} />
    </Card>
  );
});
ThemeCard.displayName = 'ThemeCard';

const AddThemeButton: React.FC<{ onOpenNew: (base: 'current' | 'default') => void }> = React.memo(({ onOpenNew }) => {
  const { token } = antdTheme.useToken();
  const { modal } = App.useApp();
  const { t } = useTranslation();
  const colorSettings = (token as typeof token & { colorSettings?: string }).colorSettings || token.colorPrimary;

  const handleClick = useCallback(() => {
    const modalRef = modal.confirm({
      title: t('Add new theme'),
      closable: true,
      maskClosable: true,
      width: 'fit-content',
      footer: (
        <Space style={{ float: 'right', marginTop: token.margin, justifyContent: 'flex-end' }} wrap>
          <Button
            onClick={() => {
              onOpenNew('current');
              modalRef.destroy();
            }}
          >
            {t('Edit based on current theme')}
          </Button>
          <Button
            type="primary"
            onClick={() => {
              onOpenNew('default');
              modalRef.destroy();
            }}
          >
            {t('Create a brand new theme')}
          </Button>
        </Space>
      ),
    });
  }, [modal, onOpenNew, t, token.margin]);

  return (
    <Button
      type="dashed"
      style={{
        width: 240,
        height: 240,
        borderRadius: token.borderRadiusLG,
        borderColor: colorSettings,
        color: colorSettings,
      }}
      icon={<PlusOutlined />}
      onClick={handleClick}
    >
      {t('Add new theme')}
    </Button>
  );
});
AddThemeButton.displayName = 'AddThemeButton';

const ThemeListPage: React.FC = () => {
  const ctx = useFlowContext();
  const { t } = useTranslation();
  const { token } = antdTheme.useToken();
  const { modal, message } = App.useApp();
  const { theme: currentGlobalTheme, getCurrentEditingTheme, getCurrentSettingTheme } = useGlobalTheme();

  const currentGlobalThemeRef = useRef(currentGlobalTheme);
  currentGlobalThemeRef.current = currentGlobalTheme;
  const getSettingThemeRef = useRef(getCurrentSettingTheme);
  getSettingThemeRef.current = getCurrentSettingTheme;

  const contextUserThemeId = getUserThemeId(ctx.user);
  const [selectedUserThemeId, setSelectedUserThemeId] = useState(() => contextUserThemeId);
  const [fallbackDrawerState, setFallbackDrawerState] = useState<OpenThemeEditorOptions | null>(null);
  const [fallbackWidth, setFallbackWidth] = useState<number>(() => getStoredDrawerWidth());

  useEffect(() => {
    setSelectedUserThemeId(contextUserThemeId);
  }, [contextUserThemeId]);

  const {
    data = [],
    loading,
    error: requestError,
    refresh,
    mutate,
  } = useRequest(() => listThemes(ctx.api, { force: true }), {
    refreshDeps: [ctx.api],
  });

  useEffect(() => {
    if (requestError) {
      error(requestError);
    }
  }, [requestError]);

  const defaultThemeItem = useMemo(() => data.find((item) => item.default), [data]);
  const effectiveTheme = useMemo(() => getEffectiveTheme(data, selectedUserThemeId), [data, selectedUserThemeId]);
  const editingThemeId = getCurrentEditingTheme()?.id;

  const handleSavedItem = useCallback(
    (savedItem: ThemeItem, isNew: boolean) => {
      mutate((prev = []) => {
        const nextList = isNew
          ? [...prev, savedItem]
          : prev.map((existing) => (isSameThemeId(existing.id, savedItem.id) ? savedItem : existing));
        setCachedThemes(ctx.api, nextList);
        return nextList;
      });
      if (isNew) {
        setSelectedUserThemeId(savedItem.id);
      }
    },
    [ctx.api, mutate],
  );

  const openEditor = useCallback(
    (options: OpenThemeEditorOptions) => {
      const target =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLDivElement>(`#${GLOBAL_EMBED_CONTAINER_ID}`)
          : null;

      if (!target || !ctx.viewer?.embed) {
        setFallbackWidth(getStoredDrawerWidth());
        setFallbackDrawerState(options);
        return;
      }

      const initialWidth = getStoredDrawerWidth();

      ctx.viewer.embed({
        type: 'embed',
        target,
        title: t('Antd Style Theme'),
        styles: {
          body: {
            padding: 0,
            overflow: 'hidden',
            height: '100%',
          },
        },
        onOpen() {
          applyEmbedTargetWidth(target, initialWidth);
        },
        onClose() {
          if (target.dataset[EMBED_REPLACING_DATA_KEY] !== '1') {
            target.style.width = 'auto';
            target.style.maxWidth = 'none';
            target.style.minWidth = 'auto';
          }
        },
        content: (view: EmbedViewHandle) => (
          <ThemeEditorPanel view={view} embedTarget={target} refresh={refresh} onSaved={handleSavedItem} {...options} />
        ),
      });
    },
    [ctx.viewer, handleSavedItem, refresh, t],
  );

  const handleEdit = useCallback(
    (item: ThemeItem) => {
      const activeBaseline = getSettingThemeRef.current?.() || currentGlobalThemeRef.current || defaultTheme;
      openEditor({
        editingTheme: item,
        initialTheme: normalizeTheme(item.config, defaultTheme),
        settingTheme: activeBaseline,
      });
    },
    [openEditor],
  );

  const handleOpenNew = useCallback(
    (base: 'current' | 'default') => {
      const activeBaseline = getSettingThemeRef.current?.() || currentGlobalThemeRef.current || defaultTheme;
      const sourceConfig = base === 'current' ? activeBaseline : defaultTheme;
      openEditor({
        editingTheme: null,
        initialTheme: normalizeTheme(sourceConfig, defaultTheme),
        settingTheme: activeBaseline,
      });
    },
    [openEditor],
  );

  const handleApplyTheme = useCallback(
    async (item: ThemeItem) => {
      const prevThemeId = selectedUserThemeId;
      setSelectedUserThemeId(item.id);
      setUserThemeIdInMemory(ctx.user, item.id);
      dispatchThemeRefresh({ themeId: item.id, themes: data }, ctx.app?.eventBus);
      try {
        await updateUserTheme(ctx.api, item.id);
        message.success(t('Applied successfully'));
      } catch (err) {
        setSelectedUserThemeId(prevThemeId);
        setUserThemeIdInMemory(ctx.user, prevThemeId ?? null);
        dispatchThemeRefresh({ themeId: prevThemeId ?? null, themes: data }, ctx.app?.eventBus);
        error(err);
      }
    },
    [ctx.api, ctx.app?.eventBus, ctx.user, data, message, selectedUserThemeId, t],
  );

  const handleDelete = useCallback(
    (item: ThemeItem) => {
      if (isSameThemeId(item.id, defaultThemeItem?.id)) {
        return;
      }

      modal.confirm({
        title: t('Delete theme'),
        content: t('Deletion is unrecoverable. Confirm deletion?'),
        onOk: async () => {
          const previousList = data;
          const nextList = data.filter((entry) => !isSameThemeId(entry.id, item.id));
          mutate(nextList);
          setCachedThemes(ctx.api, nextList);

          try {
            await ctx.api.request({
              url: `antdStyleThemeConfig:destroy/${item.id}`,
            });

            if (isSameThemeId(item.id, selectedUserThemeId)) {
              await updateUserTheme(ctx.api, null);
              setUserThemeIdInMemory(ctx.user, null);
              setSelectedUserThemeId(undefined);
              dispatchThemeRefresh({ themeId: null, themes: nextList }, ctx.app?.eventBus);
            }

            message.success(t('Deleted successfully'));
          } catch (err) {
            mutate(previousList);
            invalidateThemesCache(ctx.api);
            error(err);
          }
        },
      });
    },
    [ctx.api, ctx.app?.eventBus, ctx.user, data, defaultThemeItem?.id, message, modal, mutate, selectedUserThemeId, t],
  );

  const handleSwitchOptional = useCallback(
    async (item: ThemeItem, checked: boolean) => {
      const previousList = data;
      const nextList = data.map((entry) =>
        isSameThemeId(entry.id, item.id)
          ? { ...entry, optional: checked, ...(checked ? {} : { default: false }) }
          : entry,
      );
      mutate(nextList);
      setCachedThemes(ctx.api, nextList);

      try {
        await ctx.api.request({
          url: `antdStyleThemeConfig:update/${item.id}`,
          method: 'post',
          data: checked ? { optional: true } : { optional: false, default: false },
        });

        if (!checked && isSameThemeId(item.id, selectedUserThemeId)) {
          await updateUserTheme(ctx.api, null);
          setUserThemeIdInMemory(ctx.user, null);
          setSelectedUserThemeId(undefined);
          dispatchThemeRefresh({ themeId: null, themes: nextList }, ctx.app?.eventBus);
        } else {
          dispatchThemeRefresh({ themes: nextList }, ctx.app?.eventBus);
        }

        message.success(t('Updated successfully'));
      } catch (err) {
        mutate(previousList);
        invalidateThemesCache(ctx.api);
        error(err);
      }
    },
    [ctx.api, ctx.app?.eventBus, ctx.user, data, message, mutate, selectedUserThemeId, t],
  );

  const handleSwitchDefault = useCallback(
    async (item: ThemeItem, checked: boolean) => {
      const previousList = data;
      const nextList = data.map((entry) => {
        if (isSameThemeId(entry.id, item.id)) {
          return { ...entry, default: checked, ...(checked ? { optional: true } : {}) };
        }
        return checked ? { ...entry, default: false } : entry;
      });
      mutate(nextList);
      setCachedThemes(ctx.api, nextList);

      try {
        await ctx.api.request({
          url: `antdStyleThemeConfig:update/${item.id}`,
          method: 'post',
          data: checked ? { optional: true, default: true } : { default: false },
        });
        dispatchThemeRefresh({ themes: nextList }, ctx.app?.eventBus);
        message.success(t('Updated successfully'));
      } catch (err) {
        mutate(previousList);
        invalidateThemesCache(ctx.api);
        error(err);
      }
    },
    [ctx.api, ctx.app?.eventBus, data, message, mutate, t],
  );

  if (loading && !data.length) {
    return <Spin />;
  }

  return (
    <>
      <Space size={token.marginLG} wrap>
        {data.map((item) => (
          <ThemeCard
            key={String(item.id)}
            item={item}
            isCurrent={isSameThemeId(item.id, effectiveTheme?.id)}
            isDefault={isSameThemeId(item.id, defaultThemeItem?.id)}
            isEditing={isSameThemeId(item.id, editingThemeId)}
            onEdit={handleEdit}
            onApply={handleApplyTheme}
            onDelete={handleDelete}
            onSwitchOptional={handleSwitchOptional}
            onSwitchDefault={handleSwitchDefault}
          />
        ))}
        <AddThemeButton onOpenNew={handleOpenNew} />
      </Space>

      <Drawer
        open={Boolean(fallbackDrawerState)}
        mask={false}
        closable={false}
        destroyOnClose
        placement="right"
        width={fallbackWidth}
        styles={{
          body: { padding: 0, overflow: 'hidden', height: '100%' },
          wrapper: { minWidth: MIN_DRAWER_WIDTH, maxWidth: '92vw' },
        }}
        onClose={() => setFallbackDrawerState(null)}
      >
        {fallbackDrawerState && (
          <ThemeEditorPanel
            onCloseFallback={() => setFallbackDrawerState(null)}
            onWidthChange={setFallbackWidth}
            refresh={refresh}
            onSaved={handleSavedItem}
            {...fallbackDrawerState}
          />
        )}
      </Drawer>
    </>
  );
};

ThemeListPage.displayName = 'ThemeListPage';

export default ThemeListPage;
