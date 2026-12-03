/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useRequest } from 'ahooks';
import { Card, Spin, Tabs, Typography, message } from 'antd';
import React, { useEffect, useState } from 'react';
import type { AvailableItemsPayload, EntityId } from '../../shared/types';
import { useMigrationApi, type MigrationProfileRecord } from '../api';
import { useT } from '../locale';
import { ExportTab } from './ExportTab';
import { ImportTab } from './ImportTab';
import { RunsAndProfilesTab } from './RunsAndProfilesTab';

const { Title, Text } = Typography;

const EMPTY_AVAILABLE: AvailableItemsPayload = {
  collections: [],
  workflows: [],
  routes: [],
  uiSchemas: [],
  capabilities: {
    workflow: false,
    manualApproval: false,
    externalStorage: false,
    fileManagerStorage: false,
    gitManager: false,
  },
};

export default function MigrationPage() {
  const t = useT();
  const api = useMigrationApi();

  const [activeTab, setActiveTab] = useState('export');
  const [available, setAvailable] = useState<AvailableItemsPayload>(EMPTY_AVAILABLE);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [selectedWorkflows, setSelectedWorkflows] = useState<EntityId[]>([]);
  const [selectedRoutes, setSelectedRoutes] = useState<EntityId[]>([]);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [runsRefreshToken, setRunsRefreshToken] = useState(0);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (busyMessage) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [busyMessage]);

  const { run: reloadAvailable, loading: loadingItems } = useRequest(() => api.listAvailable(), {
    onSuccess: (payload) => {
      setAvailable(payload ?? EMPTY_AVAILABLE);
    },
    onError: () => {
      setAvailable(EMPTY_AVAILABLE);
    },
  });

  const handleLoadProfile = (profile: MigrationProfileRecord) => {
    const sel = profile.selection ?? {};
    setSelectedCollections(Array.isArray(sel.collections) ? sel.collections.map(String) : []);
    setSelectedWorkflows(Array.isArray(sel.workflows) ? (sel.workflows as EntityId[]) : []);
    setSelectedRoutes(Array.isArray(sel.desktopRoutes) ? (sel.desktopRoutes as EntityId[]) : []);
    setActiveTab('export');
    message.info(t('Loaded selection from profile "{{name}}".', { name: profile.name }));
  };

  return (
    <main style={{ padding: 24 }}>
      <Card>
        <header style={{ marginBottom: 16 }}>
          <Title level={1} style={{ fontSize: 24, marginBottom: 4 }}>
            {t('Migration Manager')}
          </Title>
          <Text type="secondary">
            {t(
              'Export, validate, and synchronize collections, workflows, routes, FlowModels (v2), and UI schemas via Local, External Storage, Git Manager, and Workflows.',
            )}
          </Text>
        </header>

        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: 'export',
              label: t('Export'),
              children: (
                <ExportTab
                  available={available}
                  loadingItems={loadingItems}
                  selectedCollections={selectedCollections}
                  setSelectedCollections={setSelectedCollections}
                  selectedWorkflows={selectedWorkflows}
                  setSelectedWorkflows={setSelectedWorkflows}
                  selectedRoutes={selectedRoutes}
                  setSelectedRoutes={setSelectedRoutes}
                  onBusyChange={setBusyMessage}
                  onRunQueued={() => setRunsRefreshToken((v) => v + 1)}
                />
              ),
            },
            {
              key: 'import',
              label: t('Import & Diff Preview'),
              children: (
                <ImportTab
                  available={available}
                  onBusyChange={setBusyMessage}
                  onImportApplied={() => {
                    reloadAvailable();
                    setRunsRefreshToken((v) => v + 1);
                  }}
                />
              ),
            },
            {
              key: 'runs',
              label: t('Profiles & Workflow Runs'),
              children: (
                <RunsAndProfilesTab refreshToken={runsRefreshToken} onLoadProfileSelection={handleLoadProfile} />
              ),
            },
          ]}
        />
      </Card>

      <Spin spinning={Boolean(busyMessage)} fullscreen tip={busyMessage ?? undefined} />
    </main>
  );
}
