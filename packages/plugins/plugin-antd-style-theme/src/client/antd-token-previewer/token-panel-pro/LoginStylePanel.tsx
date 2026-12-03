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
import { Button, Collapse, Input, InputNumber, Tooltip, Typography } from 'antd';
import classNames from 'classnames';
import type { FC } from 'react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncyFn } from 'use-debouncy';
import type { LoginThemeTokens, MutableTheme } from '../../../types';
import { useTranslation } from '../../locale';
import ColorPanel from '../ColorPanel';
import makeStyle from '../utils/makeStyle';

const { Panel } = Collapse;
const { Text } = Typography;

const useStyle = makeStyle('LoginStylePanel', (token) => ({
  '.login-style-panel': {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'auto',
    padding: '12px 16px 20px',
    contain: 'layout style paint',

    '.login-style-panel-summary': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
      padding: '4px 8px',
      borderRadius: token.borderRadiusSM,
      backgroundColor: token.colorFillQuaternary,
    },

    '.login-style-panel-item': {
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

    '.login-style-panel-label': {
      flex: '1 1 140px',
      minWidth: 0,
      fontSize: 13,
      color: token.colorText,
    },

    '.login-style-panel-controls': {
      flex: '0 1 auto',
      display: 'flex',
      alignItems: 'center',
      gap: 6,
    },

    '.login-style-panel-preview': {
      marginBottom: 14,
      borderRadius: token.borderRadiusLG,
      overflow: 'hidden',
      border: `1px solid ${token.colorBorderSecondary}`,
      height: 164,
      flex: 'none',
      position: 'relative',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      contain: 'layout style paint',
    },

    '.login-style-panel-preview-card': {
      padding: '16px 24px',
      borderRadius: 8,
      textAlign: 'center',
      minWidth: 132,
      fontSize: 12,
    },
  },
}));

interface LoginTokenDef {
  key: keyof LoginThemeTokens;
  label: string;
  type: 'text' | 'color' | 'number';
  min?: number;
  max?: number;
}

const loginTokens: Record<'appBranding' | 'background' | 'logo' | 'card' | 'button', LoginTokenDef[]> = {
  appBranding: [
    { key: 'appFavicon', label: 'Favicon URL', type: 'text' },
    { key: 'appTitle', label: 'App Title', type: 'text' },
  ],
  background: [
    { key: 'loginBgColor', label: 'Background Color', type: 'color' },
    { key: 'loginBgImage', label: 'Background Image URL', type: 'text' },
    { key: 'loginBgGradient', label: 'Background Gradient CSS', type: 'text' },
  ],
  logo: [
    { key: 'loginLogoUrl', label: 'Login Logo URL', type: 'text' },
    { key: 'loginLogoHeight', label: 'Logo Height (px)', type: 'number', min: 16, max: 200 },
  ],
  card: [
    { key: 'loginCardBg', label: 'Card Background', type: 'color' },
    { key: 'loginCardBorderRadius', label: 'Card Border Radius', type: 'number', min: 0, max: 48 },
    { key: 'loginCardShadow', label: 'Card Box Shadow', type: 'text' },
    { key: 'loginCardWidth', label: 'Card Width (px)', type: 'number', min: 240, max: 960 },
  ],
  button: [
    { key: 'loginBtnBg', label: 'Button Background', type: 'color' },
    { key: 'loginBtnBorderRadius', label: 'Button Border Radius', type: 'number', min: 0, max: 32 },
  ],
};

const ALL_LOGIN_TOKEN_KEYS: (keyof LoginThemeTokens)[] = Object.values(loginTokens)
  .flat()
  .map((item) => item.key);

interface LoginTokenRowProps {
  def: LoginTokenDef;
  label: string;
  rawValue: string | number | undefined;
  autoPlaceholder: string;
  resetLabel: string;
  onChange: (key: keyof LoginThemeTokens, value: string | number | undefined) => void;
}

const LoginTokenRow: FC<LoginTokenRowProps> = React.memo(
  ({ def, label, rawValue, autoPlaceholder, resetLabel, onChange }) => {
    const [draft, setDraft] = useState<string | number | undefined>(rawValue);
    const focusedRef = useRef(false);

    useEffect(() => {
      if (!focusedRef.current) {
        setDraft(rawValue);
      }
    }, [rawValue]);

    const debouncedEmit = useDebouncyFn((nextValue: string | number | undefined) => {
      onChange(def.key, nextValue);
    }, 120);

    const commit = useCallback(
      (nextValue: string | number | undefined) => {
        setDraft(nextValue);
        debouncedEmit(nextValue);
      },
      [debouncedEmit],
    );

    const handleReset = useCallback(() => {
      focusedRef.current = false;
      setDraft(undefined);
      onChange(def.key, undefined);
    }, [def.key, onChange]);

    const isModified = rawValue !== undefined && rawValue !== '';
    const resetButton = isModified ? (
      <Tooltip title={resetLabel}>
        <Button
          type="text"
          size="small"
          aria-label={`${resetLabel} ${label}`}
          icon={<UndoOutlined style={{ fontSize: 12 }} />}
          onClick={handleReset}
        />
      </Tooltip>
    ) : null;

    if (def.type === 'color') {
      const colorStr = typeof draft === 'string' ? draft : '';
      return (
        <div className="login-style-panel-item">
          <span className="login-style-panel-label" style={{ fontWeight: isModified ? 600 : 400 }}>
            {label}
          </span>
          <div className="login-style-panel-controls">
            {resetButton}
            <StablePopover
              trigger="click"
              placement="bottomRight"
              overlayInnerStyle={{ padding: 0 }}
              content={
                <ColorPanel
                  alpha
                  color={colorStr || '#ffffff'}
                  onChange={(v) => commit(v)}
                  style={{ border: 'none' }}
                />
              }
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
                    backgroundColor: colorStr || 'transparent',
                    boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)',
                  }}
                />
              </button>
            </StablePopover>
            <Input
              size="small"
              aria-label={label}
              value={colorStr}
              placeholder="auto"
              onFocus={() => {
                focusedRef.current = true;
              }}
              onBlur={() => {
                focusedRef.current = false;
              }}
              onChange={(e) => commit(e.target.value.trim() ? e.target.value : undefined)}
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
    }

    if (def.type === 'number') {
      return (
        <div className="login-style-panel-item">
          <span className="login-style-panel-label" style={{ fontWeight: isModified ? 600 : 400 }}>
            {label}
          </span>
          <div className="login-style-panel-controls">
            {resetButton}
            <InputNumber
              size="small"
              min={def.min}
              max={def.max}
              aria-label={label}
              value={typeof draft === 'number' ? draft : undefined}
              onFocus={() => {
                focusedRef.current = true;
              }}
              onBlur={() => {
                focusedRef.current = false;
              }}
              onChange={(val) => commit(val ?? undefined)}
              style={{ width: 96, borderColor: isModified ? '#1677ff' : undefined }}
              placeholder={autoPlaceholder}
            />
          </div>
        </div>
      );
    }

    const strVal = typeof draft === 'string' ? draft : '';
    const isUrlField = def.key.includes('Url') || def.key.includes('Image') || def.key === 'appFavicon';
    return (
      <div className="login-style-panel-item">
        <span className="login-style-panel-label" style={{ fontWeight: isModified ? 600 : 400 }}>
          {label}
        </span>
        <div className="login-style-panel-controls">
          {resetButton}
          <Input
            size="small"
            allowClear
            aria-label={label}
            value={strVal}
            onFocus={() => {
              focusedRef.current = true;
            }}
            onBlur={() => {
              focusedRef.current = false;
            }}
            onChange={(e) => commit(e.target.value || undefined)}
            style={{ width: 220, maxWidth: '52vw', borderColor: isModified ? '#1677ff' : undefined }}
            placeholder={isUrlField ? 'https://...' : ''}
          />
        </div>
      </div>
    );
  },
);
LoginTokenRow.displayName = 'LoginTokenRow';

export type LoginStylePanelProps = {
  theme: MutableTheme;
  style?: React.CSSProperties;
};

const LoginStylePanel: FC<LoginStylePanelProps> = ({ theme, style }) => {
  const [wrapSSR, hashId] = useStyle();
  const { t } = useTranslation();
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const handleChange = useCallback((tokenKey: keyof LoginThemeTokens, value: string | number | undefined) => {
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

  const handleResetAllLogin = useCallback(() => {
    const latestTheme = themeRef.current;
    const nextToken: Record<string, unknown> = { ...(latestTheme.config.token || {}) };
    for (const key of ALL_LOGIN_TOKEN_KEYS) {
      delete nextToken[key];
    }
    latestTheme.onThemeChange?.(
      {
        ...latestTheme.config,
        token: nextToken,
      },
      ['token'],
    );
  }, []);

  const tokenRecord = useMemo(() => (theme.config.token || {}) as Record<string, unknown>, [theme.config.token]);
  const getString = (key: string): string => {
    const val = tokenRecord[key];
    return typeof val === 'string' ? val : '';
  };
  const getNumber = (key: string): number | undefined => {
    const val = tokenRecord[key];
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
  };
  const getRaw = (def: LoginTokenDef): string | number | undefined => {
    return def.type === 'number' ? getNumber(def.key) : getString(def.key) || undefined;
  };

  const modifiedCount = useMemo(() => {
    return ALL_LOGIN_TOKEN_KEYS.filter((key) => {
      const val = tokenRecord[key];
      return val !== undefined && val !== '';
    }).length;
  }, [tokenRecord]);

  const bgColor = getString('loginBgColor') || '#f0f2f5';
  const bgGradient = getString('loginBgGradient');
  const bgImage = getString('loginBgImage');
  const cardBg = getString('loginCardBg') || '#ffffff';
  const cardRadius = getNumber('loginCardBorderRadius') ?? 8;
  const cardShadow = getString('loginCardShadow') || '0 2px 8px rgba(0,0,0,0.15)';
  const logoUrl = getString('loginLogoUrl');
  const logoHeight = getNumber('loginLogoHeight') ?? 32;
  const btnBg = getString('loginBtnBg') || getString('colorPrimary') || '#1677ff';
  const btnRadius = getNumber('loginBtnBorderRadius') ?? 4;

  const previewBg: React.CSSProperties = {
    backgroundColor: bgColor,
    ...(bgGradient ? { background: bgGradient } : {}),
    ...(bgImage ? { backgroundImage: `url(${bgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' } : {}),
  };

  const resetLabel = t('Reset');
  const autoPlaceholder = t('auto');

  const renderSection = (items: LoginTokenDef[]) =>
    items.map((item) => (
      <LoginTokenRow
        key={item.key}
        def={item}
        label={t(item.label)}
        rawValue={getRaw(item)}
        autoPlaceholder={autoPlaceholder}
        resetLabel={resetLabel}
        onChange={handleChange}
      />
    ));

  return wrapSSR(
    <div className={classNames(hashId, 'login-style-panel')} style={style}>
      {modifiedCount > 0 && (
        <div className="login-style-panel-summary">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('{{count}} token(s) modified', { count: modifiedCount })}
          </Text>
          <Typography.Link style={{ fontSize: 12 }} onClick={handleResetAllLogin}>
            {t('Reset All')}
          </Typography.Link>
        </div>
      )}

      <div className="login-style-panel-preview" style={previewBg}>
        <div
          className="login-style-panel-preview-card"
          style={{
            backgroundColor: cardBg,
            borderRadius: cardRadius,
            boxShadow: cardShadow,
          }}
        >
          {logoUrl ? (
            <img
              src={logoUrl}
              loading="lazy"
              width={logoHeight * 2.5}
              height={logoHeight}
              style={{
                height: logoHeight,
                width: 'auto',
                display: 'block',
                margin: '0 auto 8px',
              }}
              alt="logo"
            />
          ) : (
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8, color: '#333' }}>{t('Logo')}</div>
          )}
          <div style={{ width: 88, height: 8, backgroundColor: '#e0e0e0', borderRadius: 4, marginBottom: 6 }} />
          <div style={{ width: 88, height: 8, backgroundColor: '#e0e0e0', borderRadius: 4, marginBottom: 8 }} />
          <div
            style={{
              width: 88,
              height: 22,
              backgroundColor: btnBg,
              borderRadius: btnRadius,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 10,
              color: '#fff',
            }}
          >
            {t('Sign In')}
          </div>
        </div>
      </div>

      <Collapse defaultActiveKey={['appBranding', 'background', 'logo', 'card', 'button']} ghost size="small">
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🌐 App Branding')}</span>} key="appBranding">
          {renderSection(loginTokens.appBranding)}
        </Panel>
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🖼️ Background')}</span>} key="background">
          {renderSection(loginTokens.background)}
        </Panel>
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🏷️ Logo')}</span>} key="logo">
          {renderSection(loginTokens.logo)}
        </Panel>
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🃏 Login Card')}</span>} key="card">
          {renderSection(loginTokens.card)}
        </Panel>
        <Panel header={<span style={{ fontWeight: 600 }}>{t('🔘 Button')}</span>} key="button">
          {renderSection(loginTokens.button)}
        </Panel>
      </Collapse>
    </div>,
  );
};

export default LoginStylePanel;
