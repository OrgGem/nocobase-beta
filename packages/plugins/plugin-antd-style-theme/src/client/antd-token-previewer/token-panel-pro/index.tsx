/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Tabs } from 'antd';
import classNames from 'classnames';
import type { FC } from 'react';
import React, { useEffect, useMemo, useState } from 'react';
import { Theme } from '../../../types';
import { useTranslation } from '../../locale';
import type { SelectedToken } from '../interface';
import { tokenCategory } from '../meta';
import type { TokenGroup } from '../meta/interface';
import makeStyle from '../utils/makeStyle';
import AliasPanel from './AliasPanel';
import ComponentTokenPanel from './ComponentTokenPanel';
import LayoutStylePanel from './LayoutStylePanel';
import LoginStylePanel from './LoginStylePanel';
import TokenContent from './TokenContent';

const CUSTOM_TAB_KEYS = new Set(['components', 'layout', 'login']);

const useStyle = makeStyle('TokenPanelPro', (token) => ({
  '.token-panel-pro': {
    height: '100%',
    width: '100%',
    minWidth: 0,
    display: 'flex',
    position: 'relative',
    borderInlineEnd: `1px solid ${token.colorBorderSecondary}`,
    [`.token-panel-pro-tabs${token.rootCls}-tabs`]: {
      height: '100%',
      minWidth: 0,
      display: 'flex',
      flexDirection: 'column',
      [`> ${token.rootCls}-tabs-nav`]: {
        margin: 0,
        padding: '0 12px',
        flex: 'none',
        backgroundColor: token.colorBgContainer,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      },
      [`${token.rootCls}-tabs-content-holder`]: {
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
      },
      [`${token.rootCls}-tabs-content`]: {
        height: '100%',
        [`${token.rootCls}-tabs-tabpane`]: {
          height: '100%',
          overflow: 'hidden',
        },
      },
    },
  },
}));

export type TokenPanelProProps = {
  className?: string;
  style?: React.CSSProperties;
  theme: Theme;
  selectedTokens?: SelectedToken;
  onTokenSelect?: (token: string | string[], type: keyof SelectedToken) => void;
  infoFollowPrimary?: boolean;
  onInfoFollowPrimaryChange?: (value: boolean) => void;
  aliasOpen?: boolean;
  onAliasOpenChange?: (value: boolean) => void;
  activeTheme?: string;
  embedded?: boolean;
};

const TokenPanelPro: FC<TokenPanelProProps> = ({
  className,
  style,
  theme,
  selectedTokens,
  onTokenSelect,
  infoFollowPrimary,
  onInfoFollowPrimaryChange,
  aliasOpen,
  onAliasOpenChange,
}) => {
  const [wrapSSR, hashId] = useStyle();
  const [activeTab, setActiveTab] = useState<string>('Color');
  const [activeGroup, setActiveGroup] = useState<string>('brandColor');
  const { t } = useTranslation();

  const activeCategory = useMemo(() => {
    return tokenCategory.reduce<TokenGroup<string> | undefined>((result, category) => {
      return result ?? category.groups.find((group) => group.key === activeGroup);
    }, undefined);
  }, [activeGroup]);

  useEffect(() => {
    if (!CUSTOM_TAB_KEYS.has(activeTab)) {
      onTokenSelect?.(activeCategory?.seedToken ?? [], 'seed');
    }
  }, [activeCategory, activeTab, onTokenSelect]);

  const showAliasPanel = !CUSTOM_TAB_KEYS.has(activeTab);

  return wrapSSR(
    <div className={classNames(hashId, className, 'token-panel-pro')} style={style}>
      <Tabs
        activeKey={activeTab}
        tabBarGutter={14}
        size="small"
        style={{ height: '100%', flex: '1 1 0', minWidth: 0 }}
        className="token-panel-pro-tabs"
        onChange={(key) => {
          setActiveTab(key);
          const matchedCategory = tokenCategory.find((category) => category.nameEn === key);
          if (matchedCategory?.groups[0]?.key) {
            setActiveGroup(matchedCategory.groups[0].key);
          }
        }}
        items={[
          ...tokenCategory.map((category) => ({
            key: category.nameEn,
            label: t(category.nameEn),
            children: (
              <TokenContent
                category={category}
                theme={theme}
                selectedTokens={selectedTokens}
                onTokenSelect={onTokenSelect}
                infoFollowPrimary={infoFollowPrimary}
                onInfoFollowPrimaryChange={onInfoFollowPrimaryChange}
                activeGroup={activeGroup}
                onActiveGroupChange={setActiveGroup}
              />
            ),
          })),
          {
            key: 'components',
            label: t('Component Styles'),
            children: <ComponentTokenPanel theme={theme} style={{ height: '100%' }} />,
          },
          {
            key: 'layout',
            label: t('Layout Styles'),
            children: <LayoutStylePanel theme={theme} style={{ height: '100%' }} />,
          },
          {
            key: 'login',
            label: t('Login Styles'),
            children: <LoginStylePanel theme={theme} style={{ height: '100%' }} />,
          },
        ]}
      />
      {showAliasPanel && (
        <AliasPanel
          open={aliasOpen}
          description={activeCategory?.aliasTokenDescription}
          onOpenChange={(value) => onAliasOpenChange?.(value)}
          activeSeeds={activeCategory?.seedToken}
          theme={theme}
          style={{
            flex: aliasOpen ? '0 0 min(300px, 38%)' : '0 0 28px',
            minWidth: aliasOpen ? 220 : 28,
            maxWidth: aliasOpen ? '42%' : 28,
          }}
          selectedTokens={selectedTokens}
          onTokenSelect={onTokenSelect}
        />
      )}
    </div>,
  );
};

export default TokenPanelPro;
