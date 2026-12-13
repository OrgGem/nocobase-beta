/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import { Configuration } from './Configuration';
import { Dashboard } from './Dashboard';
import type { Api } from './types';

export type VectorSubTabKey = 'logs' | 'configuration';

function readSubTabFromSearch(search: string): VectorSubTabKey {
  const raw = (new URLSearchParams(search).get('sub') || '').trim().toLowerCase();
  if (raw === 'configuration' || raw === 'config') return 'configuration';
  return 'logs';
}

function writeSubTabToUrl(subTab: VectorSubTabKey) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('sub') !== subTab) {
      url.searchParams.set('sub', subTab);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Ignore history API errors in non-browser test environments
  }
}

export interface VectorConsoleViewProps {
  api: Api;
  canView?: boolean;
  canConfigure?: boolean;
}

export function VectorConsoleView({ api, canView = true, canConfigure = true }: VectorConsoleViewProps) {
  const { t } = useTranslation('plugin-vector-manager');
  const [activeKey, setActiveKey] = useState<VectorSubTabKey>(() =>
    typeof window !== 'undefined' ? readSubTabFromSearch(window.location.search) : 'logs',
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setActiveKey(readSubTabFromSearch(window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const items = useMemo(
    () => [
      ...(canView
        ? [
            {
              key: 'logs',
              label: t('View logs'),
              children: <Dashboard api={api} />,
            },
          ]
        : []),
      ...(canConfigure
        ? [
            {
              key: 'configuration',
              label: t('Configuration'),
              children: <Configuration api={api} />,
            },
          ]
        : []),
    ],
    [api, canConfigure, canView, t],
  );

  const resolvedActiveKey = useMemo(() => {
    if (items.some((item) => item.key === activeKey)) return activeKey;
    return (items[0]?.key as VectorSubTabKey | undefined) || 'logs';
  }, [activeKey, items]);

  const handleTabChange = useCallback((nextKey: string) => {
    const normalized: VectorSubTabKey = nextKey === 'configuration' ? 'configuration' : 'logs';
    setActiveKey(normalized);
    writeSubTabToUrl(normalized);
  }, []);

  return (
    <div style={{ padding: 24 }}>
      <Tabs activeKey={resolvedActiveKey} onChange={handleTabChange} items={items} />
    </div>
  );
}

export default VectorConsoleView;
