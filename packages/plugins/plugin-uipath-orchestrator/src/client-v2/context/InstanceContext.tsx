// SPDX-License-Identifier: Apache-2.0

import React, { createContext, useCallback, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { useRequest } from 'ahooks';
import { useApp } from '@nocobase/client-v2';
import { getListRows } from '../utils/apiResponse';
import type { DateRangeValue } from '../utils/odataFilters';
import { selectInitialFolder } from '../utils/folderSelection';

export type UiPathMainTab = 'overview' | 'jobs' | 'queues' | 'logs' | 'business' | 'admin';
export type UiPathAdminTab = 'processes' | 'assets' | 'robots' | 'folders' | 'alerts' | 'instances';
export type TimePreset = '15m' | '1h' | '6h' | '24h' | '7d' | 'all' | 'custom';
export type AutoRefreshSeconds = 0 | 30 | 60;
export type JobQuickFilter = 'all' | 'issues' | 'running' | 'pending' | 'successful';
export type QueueQuickFilter =
  | 'all'
  | 'failed'
  | 'appException'
  | 'businessException'
  | 'abandoned'
  | 'retried'
  | 'active';
export type LogQuickFilter = 'all' | 'errors' | 'warnPlus' | 'info';

export interface IssueCounts {
  jobs: number;
  queues: number;
  logs: number;
}

export interface DrilldownPreset {
  jobQuickFilter?: JobQuickFilter;
  queueQuickFilter?: QueueQuickFilter;
  logQuickFilter?: LogQuickFilter;
  logJobKey?: string;
  logQueueItem?: string;
  adminTab?: UiPathAdminTab;
  alertSubTab?: 'rules' | 'webhooks';
}

export type ActiveDrilldown = (DrilldownPreset & { seq: number }) | null;

const PRESET_MINUTES: Partial<Record<TimePreset, number>> = {
  '15m': 15,
  '1h': 60,
  '6h': 360,
  '24h': 1440,
  '7d': 10080,
};

export function computePresetDateRange(preset: TimePreset, nowMs = Date.now()): DateRangeValue {
  const minutes = PRESET_MINUTES[preset];
  if (!minutes) return null;
  return [new Date(nowMs - minutes * 60_000), new Date(nowMs)];
}

interface UiPathInstanceRecord {
  id: string | number;
  isDefault?: boolean;
  defaultFolderId?: number | null;
  defaultFolderKey?: string | null;
  defaultFolderPath?: string | null;
  [key: string]: unknown;
}

interface UiPathFolderRecord {
  folderId: number;
  folderKey?: string | null;
  fullyQualifiedName?: string | null;
  [key: string]: unknown;
}

interface InstanceContextType {
  instanceId: string | number | null;
  setInstanceId: (id: string | number | null) => void;
  instances: UiPathInstanceRecord[];
  loading: boolean;
  refreshInstances: () => void;
  folderId: number | null;
  folderKey: string | null;
  folderPath: string | null;
  folderReady: boolean;
  setFolder: (folderId: number | null, folderKey: string | null, folderPath?: string | null) => void;
  folders: UiPathFolderRecord[];
  foldersLoading: boolean;
  folderSyncError: string | null;
  refreshFolders: () => void;
  retryFolderSync: () => void;
  dateRange: DateRangeValue;
  setDateRange: (range: DateRangeValue) => void;
  timePreset: TimePreset;
  applyTimePreset: (preset: TimePreset) => void;
  customDateRange: DateRangeValue;
  setCustomDateRange: (range: DateRangeValue) => void;
  autoRefreshSeconds: AutoRefreshSeconds;
  setAutoRefreshSeconds: (seconds: AutoRefreshSeconds) => void;
  refreshTick: number;
  triggerRefresh: () => void;
  activeTab: UiPathMainTab;
  setActiveTab: (tab: UiPathMainTab) => void;
  adminTab: UiPathAdminTab;
  setAdminTab: (tab: UiPathAdminTab) => void;
  issueCounts: IssueCounts;
  setIssueCounts: (counts: IssueCounts) => void;
  drilldown: ActiveDrilldown;
  navigateToTab: (tab: UiPathMainTab, preset?: DrilldownPreset) => void;
  processFilter: string;
  setProcessFilter: (value: string) => void;
  queueFilter: string;
  setQueueFilter: (value: string) => void;
}

const DEFAULT_ISSUE_COUNTS: IssueCounts = { jobs: 0, queues: 0, logs: 0 };

const InstanceContext = createContext<InstanceContextType>({
  instanceId: null,
  setInstanceId: () => {},
  instances: [],
  loading: false,
  refreshInstances: () => {},
  folderId: null,
  folderKey: null,
  folderPath: null,
  folderReady: false,
  setFolder: () => {},
  folders: [],
  foldersLoading: false,
  folderSyncError: null,
  refreshFolders: () => {},
  retryFolderSync: () => {},
  dateRange: null,
  setDateRange: () => {},
  timePreset: 'all',
  applyTimePreset: () => {},
  customDateRange: null,
  setCustomDateRange: () => {},
  autoRefreshSeconds: 0,
  setAutoRefreshSeconds: () => {},
  refreshTick: 0,
  triggerRefresh: () => {},
  activeTab: 'overview',
  setActiveTab: () => {},
  adminTab: 'processes',
  setAdminTab: () => {},
  issueCounts: DEFAULT_ISSUE_COUNTS,
  setIssueCounts: () => {},
  drilldown: null,
  navigateToTab: () => {},
  processFilter: '',
  setProcessFilter: () => {},
  queueFilter: '',
  setQueueFilter: () => {},
});

export const useCurrentInstance = () => useContext(InstanceContext);

export const InstanceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [instanceId, setInstanceId] = useState<string | number | null>(null);
  const [folderId, setFolderId] = useState<number | null>(null);
  const [folderKey, setFolderKey] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [folderReady, setFolderReady] = useState(false);
  const [folderSyncError, setFolderSyncError] = useState<string | null>(null);
  const syncAttemptedForInstance = useRef<string | number | null>(null);
  const [timePreset, setTimePreset] = useState<TimePreset>('all');
  const [customDateRange, setCustomDateRangeState] = useState<DateRangeValue>(null);
  const [windowAnchorMs, setWindowAnchorMs] = useState<number>(() => Date.now());
  const [autoRefreshSeconds, setAutoRefreshSeconds] = useState<AutoRefreshSeconds>(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [activeTab, setActiveTab] = useState<UiPathMainTab>('overview');
  const [adminTab, setAdminTab] = useState<UiPathAdminTab>('processes');
  const [issueCounts, setIssueCounts] = useState<IssueCounts>(DEFAULT_ISSUE_COUNTS);
  const [drilldown, setDrilldown] = useState<ActiveDrilldown>(null);
  const drilldownSeq = useRef(0);
  const [processFilter, setProcessFilter] = useState('');
  const [queueFilter, setQueueFilter] = useState('');

  const api = useApp().apiClient;

  // Fetch instances
  const {
    data: instData,
    loading,
    refresh: refreshInstances,
  } = useRequest(() => api.resource('uipathInstances').list({ pageSize: 100, filter: { enabled: true } }));
  const instances = useMemo(() => getListRows<UiPathInstanceRecord>(instData), [instData]);

  // Auto-select default instance
  useEffect(() => {
    if (instances.length === 0) {
      if (instanceId !== null) {
        setInstanceId(null);
      }
      return;
    }

    if (instanceId === null || !instances.some((i: UiPathInstanceRecord) => i.id === instanceId)) {
      const defaultInst = instances.find((i: UiPathInstanceRecord) => i.isDefault);
      setInstanceId(defaultInst ? defaultInst.id : instances[0].id);
    }
  }, [instances, instanceId]);

  // Fetch cached folders for current instance
  const {
    data: folderData,
    loading: foldersLoading,
    refresh: refreshFolders,
  } = useRequest(
    async () => ({
      instanceId,
      response: await api.resource('uipathFoldersCache').list({ pageSize: 500, filter: { instanceId } }),
    }),
    {
      ready: !!instanceId,
      refreshDeps: [instanceId],
    },
  );
  const folders = useMemo(
    () => (folderData?.instanceId === instanceId ? getListRows<UiPathFolderRecord>(folderData.response) : []),
    [folderData, instanceId],
  );

  // Reset the folder while the selected instance's cache is loading. This prevents
  // folder-scoped requests from being sent with an old or missing folder header.
  useEffect(() => {
    setFolderId(null);
    setFolderKey(null);
    setFolderPath(null);
    setFolderReady(false);
    setFolderSyncError(null);
    setIssueCounts(DEFAULT_ISSUE_COUNTS);
    syncAttemptedForInstance.current = null;
  }, [instanceId]);

  const runFolderSync = useCallback(
    async (targetInstanceId: string | number) => {
      setFolderSyncError(null);
      try {
        await api.request({ url: 'uipathFolders:sync', params: { instanceId: targetInstanceId } });
        refreshFolders();
      } catch (err: unknown) {
        const errObj = err as { response?: { data?: { errors?: Array<{ message?: string }> } }; message?: string };
        const msg =
          errObj?.response?.data?.errors?.[0]?.message || errObj?.message || 'Failed to sync Orchestrator folders';
        setFolderSyncError(msg);
      }
    },
    [api, refreshFolders],
  );

  // Select the configured default folder when it still exists; otherwise use the
  // first cached folder. If the cache is empty, synchronize it once from UiPath.
  useEffect(() => {
    if (!instanceId || foldersLoading || folderData?.instanceId !== instanceId) return;

    const inst = instances.find((item) => item.id === instanceId);
    const selectedFolder = selectInitialFolder(inst, folders);

    if (selectedFolder) {
      setFolderId(selectedFolder.folderId);
      setFolderKey(selectedFolder.folderKey || null);
      setFolderPath(selectedFolder.fullyQualifiedName || inst?.defaultFolderPath || null);
      setFolderReady(true);
      setFolderSyncError(null);
      return;
    }

    if (syncAttemptedForInstance.current === instanceId) return;
    syncAttemptedForInstance.current = instanceId;
    runFolderSync(instanceId);
  }, [folderData?.instanceId, folders, foldersLoading, instanceId, instances, runFolderSync]);

  const triggerRefresh = useCallback(() => {
    setWindowAnchorMs(Date.now());
    setRefreshTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    if (!autoRefreshSeconds) return undefined;
    const timer = window.setInterval(() => {
      setWindowAnchorMs(Date.now());
      setRefreshTick((tick) => tick + 1);
    }, autoRefreshSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [autoRefreshSeconds]);

  const applyTimePreset = useCallback((preset: TimePreset) => {
    setTimePreset(preset);
    if (preset === 'all') {
      setCustomDateRangeState(null);
    }
    if (PRESET_MINUTES[preset]) {
      setWindowAnchorMs(Date.now());
    }
  }, []);

  const setCustomDateRange = useCallback((range: DateRangeValue) => {
    setCustomDateRangeState(range);
    setTimePreset(range ? 'custom' : 'all');
  }, []);

  const dateRange = useMemo<DateRangeValue>(() => {
    if (timePreset === 'custom') return customDateRange;
    if (timePreset === 'all') return null;
    return computePresetDateRange(timePreset, windowAnchorMs);
  }, [customDateRange, timePreset, windowAnchorMs]);

  const navigateToTab = useCallback((tab: UiPathMainTab, preset?: DrilldownPreset) => {
    if (preset?.adminTab) {
      setAdminTab(preset.adminTab);
    }
    if (preset) {
      drilldownSeq.current += 1;
      setDrilldown({ ...preset, seq: drilldownSeq.current });
    }
    setActiveTab(tab);
  }, []);

  const retryFolderSync = () => {
    if (!instanceId) return;
    syncAttemptedForInstance.current = instanceId;
    runFolderSync(instanceId);
  };

  const setFolder = (id: number | null, key: string | null, path?: string | null) => {
    setFolderId(id);
    setFolderKey(key);
    setFolderPath(path || null);
    setFolderReady(Boolean(id || key || path));
  };

  return (
    <InstanceContext.Provider
      value={{
        instanceId,
        setInstanceId,
        instances,
        loading,
        refreshInstances,
        folderId,
        folderKey,
        folderPath,
        folderReady,
        setFolder,
        folders,
        foldersLoading,
        folderSyncError,
        refreshFolders,
        retryFolderSync,
        dateRange,
        setDateRange: setCustomDateRange,
        timePreset,
        applyTimePreset,
        customDateRange,
        setCustomDateRange,
        autoRefreshSeconds,
        setAutoRefreshSeconds,
        refreshTick,
        triggerRefresh,
        activeTab,
        setActiveTab,
        adminTab,
        setAdminTab,
        issueCounts,
        setIssueCounts,
        drilldown,
        navigateToTab,
        processFilter,
        setProcessFilter,
        queueFilter,
        setQueueFilter,
      }}
    >
      {children}
    </InstanceContext.Provider>
  );
};
