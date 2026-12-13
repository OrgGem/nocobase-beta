// SPDX-License-Identifier: Apache-2.0

import { Alert, Tabs } from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useHaproxySession } from '../hooks/useHaproxySession';
import { useT } from '../locale';
import { HaproxyConfigView } from './HaproxyConfigView';
import { HaproxyConnectionsView } from './HaproxyConnectionsView';
import { HaproxyFleetView } from './HaproxyFleetView';
import { HaproxyMonitorView, type HaproxyMonitorTabKey } from './HaproxyMonitorView';
import { HaproxyRawConfigView } from './HaproxyRawConfigView';
import { HaproxyReverseProxyView } from './HaproxyReverseProxyView';
import { HaproxyRevisionsView } from './HaproxyRevisionsView';
import { HaproxyStorageView } from './HaproxyStorageView';
import { HaproxyTransactionsView } from './HaproxyTransactionsView';

export type HaproxyBlockViewMode = 'console' | 'monitor' | 'fleet';

export type HaproxyConsoleSubTabKey =
  | 'fleet'
  | 'reverse-proxy'
  | 'monitor'
  | 'config'
  | 'transactions'
  | 'revisions'
  | 'raw'
  | 'storage'
  | 'connections';

const VALID_SUB_TABS = new Set<HaproxyConsoleSubTabKey>([
  'fleet',
  'reverse-proxy',
  'monitor',
  'config',
  'transactions',
  'revisions',
  'raw',
  'storage',
  'connections',
]);

function readSubTabFromSearch(search: string, fallback: HaproxyConsoleSubTabKey): HaproxyConsoleSubTabKey {
  const raw = (new URLSearchParams(search).get('sub') || '').trim().toLowerCase();
  if (raw === 'raw-config') return 'raw';
  if (VALID_SUB_TABS.has(raw as HaproxyConsoleSubTabKey)) {
    return raw as HaproxyConsoleSubTabKey;
  }
  return fallback;
}

function writeSubTabToUrl(subTab: HaproxyConsoleSubTabKey) {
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

export interface HaproxyConsoleViewProps {
  viewMode?: HaproxyBlockViewMode;
  fixedConnectionId?: number;
  defaultRefreshSeconds?: number;
  defaultTab?: HaproxyMonitorTabKey;
  syncUrlSubTab?: boolean;
}

export const HaproxyConsoleView: React.FC<HaproxyConsoleViewProps> = ({
  viewMode = 'console',
  fixedConnectionId,
  defaultRefreshSeconds = 0,
  defaultTab = 'servers',
  syncUrlSubTab = false,
}) => {
  const t = useT();
  const { permissions, bootstrapping } = useHaproxySession(fixedConnectionId);
  const defaultSubTab: HaproxyConsoleSubTabKey = fixedConnectionId ? 'monitor' : 'fleet';

  const [activeKey, setActiveKey] = useState<HaproxyConsoleSubTabKey>(() =>
    syncUrlSubTab && typeof window !== 'undefined'
      ? readSubTabFromSearch(window.location.search, defaultSubTab)
      : defaultSubTab,
  );

  useEffect(() => {
    if (!syncUrlSubTab || typeof window === 'undefined') return;
    const onPopState = () => {
      setActiveKey(readSubTabFromSearch(window.location.search, defaultSubTab));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [defaultSubTab, syncUrlSubTab]);

  const canRead = Boolean(
    permissions?.canRead || permissions?.canRuntime || permissions?.canConfig || permissions?.canRawConfig,
  );

  const items = useMemo(
    () => [
      ...(canRead && !fixedConnectionId
        ? [
            {
              key: 'fleet',
              label: t('Fleet Overview'),
              children: <HaproxyFleetView />,
            },
          ]
        : []),
      ...(canRead
        ? [
            {
              key: 'reverse-proxy',
              label: t('Reverse Proxy (In → Out)'),
              children: <HaproxyReverseProxyView fixedConnectionId={fixedConnectionId} />,
            },
            {
              key: 'monitor',
              label: t('Live Stats & Runtime'),
              children: (
                <HaproxyMonitorView
                  fixedConnectionId={fixedConnectionId}
                  defaultRefreshSeconds={defaultRefreshSeconds}
                  defaultTab={defaultTab}
                />
              ),
            },
            {
              key: 'config',
              label: t('Configuration & Routing'),
              children: <HaproxyConfigView fixedConnectionId={fixedConnectionId} />,
            },
            {
              key: 'transactions',
              label: t('Transactions & Reloads'),
              children: <HaproxyTransactionsView fixedConnectionId={fixedConnectionId} />,
            },
            {
              key: 'revisions',
              label: t('Versions, Diff & Audit'),
              children: <HaproxyRevisionsView fixedConnectionId={fixedConnectionId} />,
            },
            {
              key: 'raw',
              label: t('Raw Config & Sync'),
              children: <HaproxyRawConfigView fixedConnectionId={fixedConnectionId} />,
            },
            {
              key: 'storage',
              label: t('SSL, Maps & Storage'),
              children: <HaproxyStorageView fixedConnectionId={fixedConnectionId} />,
            },
          ]
        : []),
      ...(permissions?.canManageConnections && !fixedConnectionId
        ? [
            {
              key: 'connections',
              label: t('Connections'),
              children: <HaproxyConnectionsView />,
            },
          ]
        : []),
    ],
    [canRead, defaultRefreshSeconds, defaultTab, fixedConnectionId, permissions?.canManageConnections, t],
  );

  const resolvedActiveKey = useMemo(() => {
    if (items.some((item) => item.key === activeKey)) return activeKey;
    return (items[0]?.key as HaproxyConsoleSubTabKey | undefined) || defaultSubTab;
  }, [activeKey, defaultSubTab, items]);

  const handleTabChange = useCallback(
    (nextKey: string) => {
      const normalized = VALID_SUB_TABS.has(nextKey as HaproxyConsoleSubTabKey)
        ? (nextKey as HaproxyConsoleSubTabKey)
        : defaultSubTab;
      setActiveKey(normalized);
      if (syncUrlSubTab) {
        writeSubTabToUrl(normalized);
      }
    },
    [defaultSubTab, syncUrlSubTab],
  );

  if (viewMode === 'monitor') {
    return (
      <HaproxyMonitorView
        fixedConnectionId={fixedConnectionId}
        defaultRefreshSeconds={defaultRefreshSeconds}
        defaultTab={defaultTab}
      />
    );
  }

  if (viewMode === 'fleet') {
    return <HaproxyFleetView />;
  }

  if (!bootstrapping && permissions && !permissions.canAccess) {
    return <Alert type="warning" showIcon message={t('You do not have permission to view HAProxy live stats.')} />;
  }

  const tabs = <Tabs activeKey={resolvedActiveKey} onChange={handleTabChange} items={items} />;
  return syncUrlSubTab ? <div style={{ padding: 24 }}>{tabs}</div> : tabs;
};

export default HaproxyConsoleView;
