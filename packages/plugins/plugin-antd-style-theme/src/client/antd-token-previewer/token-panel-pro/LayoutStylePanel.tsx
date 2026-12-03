/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { UndoOutlined } from '@ant-design/icons';
import { StablePopover } from '../../theme-compat';
import { Button, Collapse, Input, InputNumber, Slider, Tooltip, Typography } from 'antd';
import classNames from 'classnames';
import type { FC } from 'react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncyFn } from 'use-debouncy';
import { MutableTheme } from '../../../types';
import { useTranslation } from '../../locale';
import ColorPanel from '../ColorPanel';
import makeStyle from '../utils/makeStyle';

const { Panel } = Collapse;
const { Text } = Typography;
const { TextArea } = Input;

const useStyle = makeStyle('LayoutStylePanel', (token) => ({
  '.layout-style-panel': {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'auto',
    padding: '12px 16px 20px',
    contain: 'layout style paint',

    '.layout-style-panel-summary': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
      padding: '4px 8px',
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorFillQuaternary,
    },

    '.layout-style-panel-item': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '8px 0',
      gap: 12,
      borderBottom: `1px solid ${token.colorBorderSecondary}`,

      '&:last-child': {
        borderBottom: 'none',
      },
    },

    '.layout-style-panel-label': {
      flex: '1 1 150px',
      minWidth: 0,
      fontSize: 13,
      color: token.colorText,
    },

    '.layout-style-panel-value': {
      flex: '0 0 auto',
      display: 'flex',
      alignItems: 'center',
      gap: 6,
    },
  },
}));

interface ColorTokenEditorProps {
  tokenKey: string;
  label: string;
  value: string;
  resetLabel: string;
  onChange: (tokenKey: string, value: string | undefined) => void;
}

const ColorTokenEditor: FC<ColorTokenEditorProps> = React.memo(({ tokenKey, label, value, resetLabel, onChange }) => {
  const [draft, setDraft] = useState<string>(value);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value);
    }
  }, [value]);

  const debouncedEmit = useDebouncyFn((nextValue: string | undefined) => {
    onChange(tokenKey, nextValue);
  }, 120);

  const commit = useCallback(
    (nextValue: string) => {
      setDraft(nextValue);
      debouncedEmit(nextValue.trim() ? nextValue : undefined);
    },
    [debouncedEmit],
  );

  const handleReset = useCallback(() => {
    focusedRef.current = false;
    setDraft('');
    onChange(tokenKey, undefined);
  }, [onChange, tokenKey]);

  const isModified = Boolean(value);

  return (
    <div className="layout-style-panel-item">
      <span className="layout-style-panel-label" style={{ fontWeight: isModified ? 600 : 400 }}>
        {label}
      </span>
      <div className="layout-style-panel-value">
        {isModified && (
          <Tooltip title={resetLabel}>
            <Button
              type="text"
              size="small"
              aria-label={`${resetLabel} ${label}`}
              icon={<UndoOutlined style={{ fontSize: 12 }} />}
              onClick={handleReset}
            />
          </Tooltip>
        )}
        <StablePopover
          trigger="click"
          placement="bottomRight"
          overlayInnerStyle={{ padding: 0 }}
          content={<ColorPanel alpha color={draft || '#ffffff'} onChange={commit} style={{ border: 'none' }} />}
        >
          <button
            type="button"
            aria-label={label}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: `1px solid ${isModified ? '#1677ff' : '#d9d9d9'}`,
              borderRadius: 4,
              padding: 3,
              background: '#fff',
            }}
          >
            <span
              style={{
                width: 18,
                height: 18,
                borderRadius: 3,
                backgroundColor: draft || 'transparent',
                boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)',
              }}
            />
          </button>
        </StablePopover>
        <Input
          size="small"
          aria-label={label}
          value={draft}
          placeholder="auto"
          onFocus={() => {
            focusedRef.current = true;
          }}
          onBlur={() => {
            focusedRef.current = false;
          }}
          onChange={(e) => commit(e.target.value)}
          style={{
            width: 118,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontSize: 12,
            borderColor: isModified ? '#1677ff' : undefined,
          }}
        />
      </div>
    </div>
  );
});
ColorTokenEditor.displayName = 'ColorTokenEditor';

interface DimensionTokenEditorProps {
  tokenKey: string;
  label: string;
  min: number;
  max: number;
  value: number | undefined;
  autoPlaceholder: string;
  resetLabel: string;
  onChange: (tokenKey: string, value: number | undefined) => void;
}

const DimensionTokenEditor: FC<DimensionTokenEditorProps> = React.memo(
  ({ tokenKey, label, min, max, value, autoPlaceholder, resetLabel, onChange }) => {
    const [draft, setDraft] = useState<number | undefined>(value);
    const focusedRef = useRef(false);

    useEffect(() => {
      if (!focusedRef.current) {
        setDraft(value);
      }
    }, [value]);

    const debouncedEmit = useDebouncyFn((nextVal: number | undefined) => {
      onChange(tokenKey, nextVal);
    }, 120);

    const commit = useCallback(
      (nextVal: number | undefined) => {
        setDraft(nextVal);
        debouncedEmit(nextVal);
      },
      [debouncedEmit],
    );

    const handleReset = useCallback(() => {
      focusedRef.current = false;
      setDraft(undefined);
      onChange(tokenKey, undefined);
    }, [onChange, tokenKey]);

    const isModified = draft !== undefined;

    return (
      <div className="layout-style-panel-item">
        <span className="layout-style-panel-label" style={{ fontWeight: isModified ? 600 : 400 }}>
          {label}
        </span>
        <div className="layout-style-panel-value">
          {isModified && (
            <Tooltip title={resetLabel}>
              <Button
                type="text"
                size="small"
                aria-label={`${resetLabel} ${label}`}
                icon={<UndoOutlined style={{ fontSize: 12 }} />}
                onClick={handleReset}
              />
            </Tooltip>
          )}
          <Slider
            min={min}
            max={max}
            value={draft ?? min}
            onChange={(val) => commit(val)}
            style={{ width: 92, margin: '0 6px' }}
          />
          <InputNumber
            size="small"
            min={min}
            max={max}
            aria-label={label}
            value={draft}
            onFocus={() => {
              focusedRef.current = true;
            }}
            onBlur={() => {
              focusedRef.current = false;
            }}
            onChange={(val) => commit(val ?? undefined)}
            style={{ width: 84, borderColor: isModified ? '#1677ff' : undefined }}
            placeholder={autoPlaceholder}
          />
        </div>
      </div>
    );
  },
);
DimensionTokenEditor.displayName = 'DimensionTokenEditor';

const headerTokens = [
  { key: 'colorBgHeader', label: 'Header Background' },
  { key: 'colorPrimaryHeader', label: 'Header Primary Color' },
  { key: 'colorTextHeaderMenu', label: 'Menu Text' },
  { key: 'colorTextHeaderMenuHover', label: 'Menu Text (Hover)' },
  { key: 'colorTextHeaderMenuActive', label: 'Menu Text (Active)' },
  { key: 'colorBgHeaderMenuHover', label: 'Menu Background (Hover)' },
  { key: 'colorBgHeaderMenuActive', label: 'Menu Background (Active)' },
];

const siderTokens = [
  { key: 'colorBgSider', label: 'Sider Background' },
  { key: 'colorTextSiderMenu', label: 'Menu Text' },
  { key: 'colorTextSiderMenuHover', label: 'Menu Text (Hover)' },
  { key: 'colorTextSiderMenuActive', label: 'Menu Text (Active)' },
  { key: 'colorBgSiderMenuHover', label: 'Menu Background (Hover)' },
  { key: 'colorBgSiderMenuActive', label: 'Menu Background (Active)' },
];

const dimensionTokens = [
  { key: 'siderWidth', label: 'Sidebar Width (px)', min: 160, max: 360 },
  { key: 'borderRadiusBlock', label: 'Block Border Radius', min: 0, max: 32 },
  { key: 'paddingPageHorizontal', label: 'Page Horizontal Padding', min: 0, max: 64 },
  { key: 'paddingPageVertical', label: 'Page Vertical Padding', min: 0, max: 64 },
  { key: 'marginBlock', label: 'Block Spacing', min: 0, max: 48 },
];

const ALL_LAYOUT_TOKEN_KEYS = [
  ...headerTokens.map((item) => item.key),
  ...siderTokens.map((item) => item.key),
  ...dimensionTokens.map((item) => item.key),
  'globalStyle',
];

export type LayoutStylePanelProps = {
  theme: MutableTheme;
  style?: React.CSSProperties;
};

const LayoutStylePanel: FC<LayoutStylePanelProps> = ({ theme, style }) => {
  const [wrapSSR, hashId] = useStyle();
  const { t } = useTranslation();
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const tokenRecord = useMemo(() => (theme.config.token || {}) as Record<string, unknown>, [theme.config.token]);
  const globalStyleValue = typeof tokenRecord.globalStyle === 'string' ? tokenRecord.globalStyle : '';
  const [cssDraft, setCssDraft] = useState<string>(globalStyleValue);
  const cssFocusedRef = useRef(false);

  useEffect(() => {
    if (!cssFocusedRef.current) {
      setCssDraft(globalStyleValue);
    }
  }, [globalStyleValue]);

  const applyTokenUpdate = useCallback((tokenKey: string, value: string | number | undefined) => {
    const latestTheme = themeRef.current;
    const nextToken: Record<string, unknown> = { ...(latestTheme.config.token || {}) };
    if (value === undefined || value === '') {
      delete nextToken[tokenKey];
    } else {
      nextToken[tokenKey] = value;
    }
    latestTheme.onThemeChange?.(
      {
        ...latestTheme.config,
        token: nextToken,
      },
      ['token', tokenKey],
    );
  }, []);

  const debouncedCssUpdate = useDebouncyFn((nextCss: string) => {
    applyTokenUpdate('globalStyle', nextCss);
  }, 180);

  const handleResetAllLayout = useCallback(() => {
    const latestTheme = themeRef.current;
    const nextToken: Record<string, unknown> = { ...(latestTheme.config.token || {}) };
    for (const key of ALL_LAYOUT_TOKEN_KEYS) {
      delete nextToken[key];
    }
    setCssDraft('');
    latestTheme.onThemeChange?.(
      {
        ...latestTheme.config,
        token: nextToken,
      },
      ['token'],
    );
  }, []);

  const modifiedCount = useMemo(() => {
    return ALL_LAYOUT_TOKEN_KEYS.filter((key) => {
      const val = tokenRecord[key];
      return val !== undefined && val !== '';
    }).length;
  }, [tokenRecord]);

  const getTokenValue = (key: string): string => {
    const val = tokenRecord[key];
    return typeof val === 'string' ? val : '';
  };

  const getNumberValue = (key: string): number | undefined => {
    const val = tokenRecord[key];
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
  };

  const resetLabel = t('Reset');
  const autoPlaceholder = t('auto');

  return wrapSSR(
    <div className={classNames(hashId, 'layout-style-panel')} style={style}>
      {modifiedCount > 0 && (
        <div className="layout-style-panel-summary">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('{{count}} token(s) modified', { count: modifiedCount })}
          </Text>
          <Typography.Link style={{ fontSize: 12 }} onClick={handleResetAllLayout}>
            {t('Reset All')}
          </Typography.Link>
        </div>
      )}

      <Collapse defaultActiveKey={['header', 'sider', 'dimensions', 'globalStyle']} ghost size="small">
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🔝 Header / Navigation')}</span>} key="header">
          {headerTokens.map(({ key, label }) => (
            <ColorTokenEditor
              key={key}
              tokenKey={key}
              label={t(label)}
              value={getTokenValue(key)}
              resetLabel={resetLabel}
              onChange={applyTokenUpdate}
            />
          ))}
        </Panel>

        <Panel header={<span style={{ fontWeight: 600 }}>{t('◀️ Sidebar / Sider Menu')}</span>} key="sider">
          {siderTokens.map(({ key, label }) => (
            <ColorTokenEditor
              key={key}
              tokenKey={key}
              label={t(label)}
              value={getTokenValue(key)}
              resetLabel={resetLabel}
              onChange={applyTokenUpdate}
            />
          ))}
        </Panel>

        <Panel header={<span style={{ fontWeight: 600 }}>{t('📐 Layout Dimensions')}</span>} key="dimensions">
          {dimensionTokens.map(({ key, label, min, max }) => (
            <DimensionTokenEditor
              key={key}
              tokenKey={key}
              label={t(label)}
              min={min}
              max={max}
              value={getNumberValue(key)}
              autoPlaceholder={autoPlaceholder}
              resetLabel={resetLabel}
              onChange={applyTokenUpdate}
            />
          ))}
        </Panel>

        <Panel header={<span style={{ fontWeight: 600 }}>{t('🎨 Global CSS')}</span>} key="globalStyle">
          <TextArea
            aria-label={t('Custom Global CSS')}
            value={cssDraft}
            onFocus={() => {
              cssFocusedRef.current = true;
            }}
            onBlur={() => {
              cssFocusedRef.current = false;
            }}
            onChange={(e) => {
              const nextValue = e.target.value;
              setCssDraft(nextValue);
              debouncedCssUpdate(nextValue);
            }}
            autoSize={{ minRows: 6, maxRows: 16 }}
            placeholder={t('Enter custom CSS rules applied to the workspace...')}
            style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: 12 }}
          />
        </Panel>
      </Collapse>
    </div>,
  );
};

export default LayoutStylePanel;
