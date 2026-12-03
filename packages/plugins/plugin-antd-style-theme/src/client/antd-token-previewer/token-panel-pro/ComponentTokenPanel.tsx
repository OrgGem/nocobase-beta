/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EyeInvisibleOutlined, EyeOutlined, UndoOutlined } from '@ant-design/icons';
import { StablePopover } from '../../theme-compat';
import {
  Button,
  Collapse,
  ConfigProvider,
  Empty,
  Input,
  InputNumber,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import classNames from 'classnames';
import type { FC } from 'react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncyFn } from 'use-debouncy';
import { MutableTheme } from '../../../types';
import { useTranslation } from '../../locale';
import ColorPanel from '../ColorPanel';
import ComponentDemos from '../component-demos';
import { antdComponents } from '../component-panel';
import makeStyle from '../utils/makeStyle';
import { getComponentToken } from '../utils/statistic';

const { Panel } = Collapse;
const { Text } = Typography;

type ComponentTokenValue = string | number | boolean | undefined;
type ComponentTokenRecord = Record<string, ComponentTokenValue>;
type ComponentsConfigMap = Record<string, ComponentTokenRecord | undefined>;

const POPULAR_COMPONENTS = [
  'Menu',
  'Table',
  'Button',
  'Card',
  'Input',
  'Select',
  'Tabs',
  'Modal',
  'Drawer',
  'Form',
  'Tag',
] as const;

const useStyle = makeStyle('ComponentTokenPanel', (token) => ({
  '.component-token-panel': {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    contain: 'layout style paint',

    '.component-token-panel-header': {
      padding: '12px 16px 8px',
      flex: 'none',
      borderBottom: `1px solid ${token.colorBorderSecondary}`,
      backgroundColor: token.colorBgContainer,
    },

    '.component-token-panel-quick-tags': {
      display: 'flex',
      flexWrap: 'wrap',
      gap: 4,
      marginBottom: 8,
    },

    '.component-token-panel-toolbar': {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      flexWrap: 'wrap',
    },

    '.component-token-panel-content': {
      flex: 1,
      overflow: 'auto',
      padding: '12px 16px 20px',
    },

    '.component-token-panel-token-item': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '7px 4px',
      borderBottom: `1px solid ${token.colorBorderSecondary}`,
      gap: 12,
      contentVisibility: 'auto',
      containIntrinsicSize: 'auto 42px',
      '@supports not (content-visibility: auto)': {
        contain: 'layout style paint',
      },

      '&:last-child': {
        borderBottom: 'none',
      },

      '.component-token-panel-token-name': {
        flex: '1 1 160px',
        minWidth: 0,
        wordBreak: 'break-word',
        lineHeight: 1.35,
      },

      '.component-token-panel-token-value': {
        flex: '0 0 auto',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
      },
    },

    '.component-token-panel-preview': {
      borderRadius: token.borderRadius,
      border: `1px solid ${token.colorBorderSecondary}`,
      padding: 14,
      marginBottom: 12,
      backgroundColor: token.colorBgContainer,
      overflow: 'auto',
      maxHeight: 220,
      contain: 'layout style paint',
    },
  },
}));

const allComponentNames = Object.values(antdComponents).flat().sort();

const isColorToken = (tokenName: string): boolean => {
  const lower = tokenName.toLowerCase();
  return (
    lower.includes('color') ||
    lower.includes('bg') ||
    (lower.includes('border') && !lower.includes('radius') && !lower.includes('width') && !lower.includes('style')) ||
    lower.endsWith('shadow')
  );
};

const isNumberToken = (tokenName: string, value: ComponentTokenValue): boolean => {
  if (typeof value === 'number') return true;
  const lower = tokenName.toLowerCase();
  return (
    lower.includes('size') ||
    lower.includes('width') ||
    lower.includes('height') ||
    lower.includes('radius') ||
    lower.includes('margin') ||
    lower.includes('padding') ||
    lower.includes('fontsize') ||
    lower.includes('lineheight') ||
    lower.includes('zindex')
  );
};

type TokenEditorProps = {
  tokenName: string;
  value: ComponentTokenValue;
  defaultValue: ComponentTokenValue;
  onChange: (tokenName: string, value: ComponentTokenValue) => void;
  onReset: (tokenName: string) => void;
  isModified: boolean;
  resetLabel: string;
};

const TokenEditor: FC<TokenEditorProps> = React.memo(
  ({ tokenName, value, defaultValue, onChange, onReset, isModified, resetLabel }) => {
    const resolvedExternal = value ?? defaultValue;
    const [draft, setDraft] = useState<ComponentTokenValue>(resolvedExternal);
    const focusedRef = useRef(false);

    useEffect(() => {
      if (!focusedRef.current) {
        setDraft(resolvedExternal);
      }
    }, [resolvedExternal]);

    const debouncedEmit = useDebouncyFn((nextValue: ComponentTokenValue) => {
      onChange(tokenName, nextValue);
    }, 120);

    const commitDraft = useCallback(
      (nextValue: ComponentTokenValue) => {
        setDraft(nextValue);
        debouncedEmit(nextValue);
      },
      [debouncedEmit],
    );

    const handleResetClick = useCallback(() => {
      focusedRef.current = false;
      setDraft(defaultValue);
      onReset(tokenName);
    }, [defaultValue, onReset, tokenName]);

    const resetButton = isModified ? (
      <Tooltip title={resetLabel}>
        <Button
          type="text"
          size="small"
          aria-label={`${resetLabel} ${tokenName}`}
          icon={<UndoOutlined style={{ fontSize: 12 }} />}
          onClick={handleResetClick}
        />
      </Tooltip>
    ) : null;

    if (isColorToken(tokenName) && (typeof resolvedExternal === 'string' || resolvedExternal === undefined)) {
      const colorStr = typeof draft === 'string' ? draft : '';
      return (
        <div className="component-token-panel-token-value">
          {resetButton}
          <StablePopover
            trigger="click"
            placement="bottomRight"
            overlayInnerStyle={{ padding: 0 }}
            content={
              <ColorPanel
                alpha
                color={colorStr || '#ffffff'}
                onChange={(nextColor) => commitDraft(nextColor)}
                style={{ border: 'none' }}
              />
            }
          >
            <button
              type="button"
              aria-label={`${tokenName}: ${colorStr || 'auto'}`}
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
            aria-label={tokenName}
            value={colorStr}
            onFocus={() => {
              focusedRef.current = true;
            }}
            onBlur={() => {
              focusedRef.current = false;
            }}
            onChange={(e) => commitDraft(e.target.value)}
            style={{
              width: 118,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 12,
              borderColor: isModified ? '#1677ff' : undefined,
            }}
          />
        </div>
      );
    }

    if (isNumberToken(tokenName, resolvedExternal)) {
      return (
        <div className="component-token-panel-token-value">
          {resetButton}
          <InputNumber
            size="small"
            aria-label={tokenName}
            value={typeof draft === 'number' ? draft : undefined}
            onFocus={() => {
              focusedRef.current = true;
            }}
            onBlur={() => {
              focusedRef.current = false;
            }}
            onChange={(val) => {
              if (val === null) {
                handleResetClick();
                return;
              }
              commitDraft(val);
            }}
            style={{ width: 96, borderColor: isModified ? '#1677ff' : undefined }}
          />
        </div>
      );
    }

    return (
      <div className="component-token-panel-token-value">
        {resetButton}
        <Input
          size="small"
          aria-label={tokenName}
          value={draft != null ? String(draft) : ''}
          onFocus={() => {
            focusedRef.current = true;
          }}
          onBlur={() => {
            focusedRef.current = false;
          }}
          onChange={(e) => commitDraft(e.target.value)}
          style={{ width: 148, borderColor: isModified ? '#1677ff' : undefined }}
        />
      </div>
    );
  },
);
TokenEditor.displayName = 'TokenEditor';

export type ComponentTokenPanelProps = {
  theme: MutableTheme;
  style?: React.CSSProperties;
};

const ComponentTokenPanel: FC<ComponentTokenPanelProps> = ({ theme, style }) => {
  const [wrapSSR, hashId] = useStyle();
  const [selectedComponent, setSelectedComponent] = useState<string>('Menu');
  const [searchText, setSearchText] = useState('');
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const { t } = useTranslation();

  const themeRef = useRef(theme);
  themeRef.current = theme;

  const componentTokenInfo = useMemo(() => {
    return getComponentToken(selectedComponent) as { component?: ComponentTokenRecord } | undefined;
  }, [selectedComponent]);

  const componentTokens = useMemo<ComponentTokenRecord>(() => {
    return componentTokenInfo?.component || {};
  }, [componentTokenInfo]);

  const componentsMap = useMemo<ComponentsConfigMap>(() => {
    return (theme.config.components as ComponentsConfigMap | undefined) || {};
  }, [theme.config.components]);

  const currentComponentConfig = useMemo<ComponentTokenRecord>(() => {
    return componentsMap[selectedComponent] || {};
  }, [componentsMap, selectedComponent]);

  const selectOptions = useMemo(() => {
    return allComponentNames.map((name) => {
      const count = Object.keys(componentsMap[name] || {}).length;
      return {
        label: count > 0 ? `${name} (${count})` : name,
        value: name,
      };
    });
  }, [componentsMap]);

  const filteredTokens = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return Object.keys(componentTokens).filter((tokenName) => {
      if (modifiedOnly && !(tokenName in currentComponentConfig)) {
        return false;
      }
      if (query && !tokenName.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [componentTokens, currentComponentConfig, modifiedOnly, searchText]);

  const categorizedTokens = useMemo(() => {
    const categories: Record<string, string[]> = {
      Colors: [],
      'Sizes & Spacing': [],
      Other: [],
    };

    filteredTokens.forEach((tokenName) => {
      if (isColorToken(tokenName)) {
        categories['Colors'].push(tokenName);
      } else if (isNumberToken(tokenName, componentTokens[tokenName])) {
        categories['Sizes & Spacing'].push(tokenName);
      } else {
        categories['Other'].push(tokenName);
      }
    });

    return Object.entries(categories).filter(([, tokens]) => tokens.length > 0);
  }, [filteredTokens, componentTokens]);

  const handleTokenChange = useCallback(
    (tokenName: string, value: ComponentTokenValue) => {
      const latestTheme = themeRef.current;
      const existingComponents = (latestTheme.config.components as ComponentsConfigMap | undefined) || {};
      latestTheme.onThemeChange?.(
        {
          ...latestTheme.config,
          components: {
            ...existingComponents,
            [selectedComponent]: {
              ...(existingComponents[selectedComponent] || {}),
              [tokenName]: value,
            },
          },
        },
        ['components', selectedComponent, tokenName],
      );
    },
    [selectedComponent],
  );

  const handleTokenReset = useCallback(
    (tokenName: string) => {
      const latestTheme = themeRef.current;
      const existingComponents = (latestTheme.config.components as ComponentsConfigMap | undefined) || {};
      const currentConfig = existingComponents[selectedComponent] || {};
      const newConfig: ComponentTokenRecord = { ...currentConfig };
      delete newConfig[tokenName];
      const nextComponents: ComponentsConfigMap = { ...existingComponents };
      if (Object.keys(newConfig).length > 0) {
        nextComponents[selectedComponent] = newConfig;
      } else {
        delete nextComponents[selectedComponent];
      }
      latestTheme.onThemeChange?.(
        {
          ...latestTheme.config,
          components: nextComponents,
        },
        ['components', selectedComponent, tokenName],
      );
    },
    [selectedComponent],
  );

  const modifiedCount = Object.keys(currentComponentConfig).length;

  const handleResetAll = useCallback(() => {
    const latestTheme = themeRef.current;
    const newComponents: ComponentsConfigMap = {
      ...((latestTheme.config.components as ComponentsConfigMap | undefined) || {}),
    };
    delete newComponents[selectedComponent];
    latestTheme.onThemeChange?.(
      {
        ...latestTheme.config,
        components: newComponents,
      },
      ['components', selectedComponent],
    );
  }, [selectedComponent]);

  const resetLabel = t('Reset');
  const hasPreview = Boolean(ComponentDemos[selectedComponent]?.[0]?.demo);

  return wrapSSR(
    <div className={classNames(hashId, 'component-token-panel')} style={style}>
      <div className="component-token-panel-header">
        <div className="component-token-panel-quick-tags" role="group" aria-label={t('Select Component')}>
          {POPULAR_COMPONENTS.filter((name) => allComponentNames.includes(name)).map((name) => {
            const count = Object.keys(componentsMap[name] || {}).length;
            const active = selectedComponent === name;
            return (
              <Tag.CheckableTag
                key={name}
                checked={active}
                onChange={() => setSelectedComponent(name)}
                style={{
                  border: active ? '1px solid transparent' : '1px solid #d9d9d9',
                  marginInlineEnd: 0,
                  userSelect: 'none',
                }}
              >
                {count > 0 ? `${name} · ${count}` : name}
              </Tag.CheckableTag>
            );
          })}
        </div>

        <Select
          showSearch
          aria-label={t('Select Component')}
          style={{ width: '100%', marginBottom: 8 }}
          value={selectedComponent}
          onChange={setSelectedComponent}
          options={selectOptions}
          placeholder={t('Select Component')}
          filterOption={(input, option) =>
            String(option?.value ?? '')
              .toLowerCase()
              .includes(input.toLowerCase())
          }
        />

        <div className="component-token-panel-toolbar">
          <Input
            size="small"
            aria-label={t('Search tokens...')}
            placeholder={t('Search tokens...')}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            allowClear
            style={{ flex: '1 1 160px', minWidth: 120 }}
          />
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
            <Switch size="small" checked={modifiedOnly} onChange={setModifiedOnly} />
            <span>{t('Modified only')}</span>
          </label>
          {hasPreview && (
            <Button
              type="text"
              size="small"
              icon={showPreview ? <EyeInvisibleOutlined /> : <EyeOutlined />}
              onClick={() => setShowPreview((prev) => !prev)}
            >
              {showPreview ? t('Hide preview') : t('Show preview')}
            </Button>
          )}
        </div>

        {modifiedCount > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('{{count}} token(s) modified', { count: modifiedCount })}
            </Text>
            <Typography.Link style={{ fontSize: 12 }} onClick={handleResetAll}>
              {t('Reset All')}
            </Typography.Link>
          </div>
        )}
      </div>

      <div className="component-token-panel-content">
        {hasPreview && showPreview && (
          <div className="component-token-panel-preview">
            <ConfigProvider theme={theme.config}>{ComponentDemos[selectedComponent]?.[0]?.demo}</ConfigProvider>
          </div>
        )}

        {categorizedTokens.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={searchText || modifiedOnly ? t('No matching tokens') : t('No component tokens available')}
          />
        ) : (
          <Collapse defaultActiveKey={['Colors', 'Sizes & Spacing', 'Other']} ghost size="small">
            {categorizedTokens.map(([category, tokens]) => (
              <Panel
                header={
                  <span style={{ fontWeight: 600 }}>
                    {t(category)} ({tokens.length})
                  </span>
                }
                key={category}
              >
                {tokens.map((tokenName) => {
                  const defaultValue = componentTokens[tokenName];
                  const isModified = tokenName in currentComponentConfig;
                  const currentValue = isModified ? currentComponentConfig[tokenName] : undefined;

                  return (
                    <div className="component-token-panel-token-item" key={tokenName}>
                      <div className="component-token-panel-token-name">
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: isModified ? 600 : 'normal',
                            color: isModified ? '#1677ff' : undefined,
                          }}
                        >
                          {tokenName}
                        </Text>
                      </div>
                      <TokenEditor
                        tokenName={tokenName}
                        value={currentValue}
                        defaultValue={defaultValue}
                        onChange={handleTokenChange}
                        onReset={handleTokenReset}
                        isModified={isModified}
                        resetLabel={resetLabel}
                      />
                    </div>
                  );
                })}
              </Panel>
            ))}
          </Collapse>
        )}
      </div>
    </div>,
  );
};

export default ComponentTokenPanel;
