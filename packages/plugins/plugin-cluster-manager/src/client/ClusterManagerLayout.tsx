/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Tabs } from 'antd';
import { ClusterNodes } from './ClusterNodes';
import { CacheMonitor } from './CacheMonitor';
import { PackageInstaller } from './PackageInstaller';
import { PluginOperations } from './PluginOperations';
import { Doctor } from './Doctor';
import { JobsAndTasksView } from './JobsAndTasksView';
import { useT } from './utils';

type ClusterSubTabKey = 'nodes' | 'plugins' | 'doctor' | 'runtime' | 'jobs' | 'packages';

const VALID_SUB_TABS = new Set<ClusterSubTabKey>(['nodes', 'plugins', 'doctor', 'runtime', 'jobs', 'packages']);

function resolveSubTabFromSearch(search: string): { subTab: ClusterSubTabKey; jobsSection: 'tasks' | 'executions' } {
  const params = new URLSearchParams(search);
  const raw = (params.get('sub') || '').trim().toLowerCase();
  if (raw === 'cluster') return { subTab: 'nodes', jobsSection: 'tasks' };
  if (raw === 'cache') return { subTab: 'runtime', jobsSection: 'tasks' };
  if (raw === 'tasks') return { subTab: 'jobs', jobsSection: 'tasks' };
  if (raw === 'executions') return { subTab: 'jobs', jobsSection: 'executions' };
  if (VALID_SUB_TABS.has(raw as ClusterSubTabKey)) {
    return { subTab: raw as ClusterSubTabKey, jobsSection: 'tasks' };
  }
  return { subTab: 'nodes', jobsSection: 'tasks' };
}

function writeSubTabToUrl(subTab: ClusterSubTabKey) {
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

export function ClusterManagerLayout() {
  const t = useT();
  const initial = resolveSubTabFromSearch(typeof window !== 'undefined' ? window.location.search : '');
  const [activeKey, setActiveKey] = useState<ClusterSubTabKey>(initial.subTab);
  const [jobsSection, setJobsSection] = useState<'tasks' | 'executions'>(initial.jobsSection);

  useEffect(() => {
    const onPopState = () => {
      const next = resolveSubTabFromSearch(window.location.search);
      setActiveKey(next.subTab);
      setJobsSection(next.jobsSection);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleTabChange = useCallback((nextKey: string) => {
    const normalized = VALID_SUB_TABS.has(nextKey as ClusterSubTabKey) ? (nextKey as ClusterSubTabKey) : 'nodes';
    setActiveKey(normalized);
    writeSubTabToUrl(normalized);
  }, []);

  return (
    <div style={{ padding: 24 }}>
      <Tabs
        activeKey={activeKey}
        onChange={handleTabChange}
        items={[
          {
            key: 'nodes',
            label: t('Nodes'),
            children: <ClusterNodes />,
          },
          {
            key: 'plugins',
            label: t('Plugins'),
            children: <PluginOperations />,
          },
          {
            key: 'doctor',
            label: t('Doctor'),
            children: <Doctor />,
          },
          {
            key: 'runtime',
            label: t('Redis & Runtime'),
            children: <CacheMonitor />,
          },
          {
            key: 'jobs',
            label: t('Jobs & Tasks'),
            children: <JobsAndTasksView initialSection={jobsSection} />,
          },
          {
            key: 'packages',
            label: t('Packages'),
            children: <PackageInstaller />,
          },
        ]}
      />
    </div>
  );
}
