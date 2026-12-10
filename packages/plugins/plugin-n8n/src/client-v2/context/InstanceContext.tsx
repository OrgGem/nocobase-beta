// SPDX-License-Identifier: Apache-2.0

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import { useApp } from '@nocobase/client-v2';

export interface N8nWorkerNodeConfig {
  hostname: string;
  url: string;
}

export interface N8nInstanceItem {
  id: number;
  name: string;
  baseUrl: string;
  internalUrl?: string | null;
  previewUrl?: string | null;
  previewInternalUrl?: string | null;
  environment?: string;
  isDefault?: boolean;
  metricsEnabled?: boolean;
  collectEnabled?: boolean;
  collectIntervalSeconds?: number;
  retentionDays?: number;
  enabled?: boolean;
  workers?: N8nWorkerNodeConfig[];
  n8nVersion?: string | null;
  nodeVersion?: string | null;
  instanceRole?: string | null;
  edition?: string | null;
  lastCollectedAt?: string | null;
  lastHealthStatus?: string | null;
  lastHealthLatency?: number | null;
  lastPreviewStatus?: string | null;
  lastPreviewLatency?: number | null;
  totalWorkflows?: number | null;
  activeWorkflows?: number | null;
}

export interface N8nOverviewSummary {
  instance: N8nInstanceItem | null;
  firingAlertsCount: number;
  recentErrors24h: number;
  totalExecutions24h: number;
}

interface InstanceContextType {
  instanceId: number | null;
  setInstanceId: (id: number | null) => void;
  instances: N8nInstanceItem[];
  currentInstance: N8nInstanceItem | null;
  overview: N8nOverviewSummary | null;
  loading: boolean;
  refreshInstances: () => void;
  refreshOverview: () => void;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  executionWorkflowFilter: string | undefined;
  setExecutionWorkflowFilter: (wfId: string | undefined) => void;
  openExecutionsForWorkflow: (wfId: string) => void;
  inspectWorkflowId: string | null;
  setInspectWorkflowId: (wfId: string | null) => void;
  inspectExecutionId: string | null;
  setInspectExecutionId: (execId: string | null) => void;
}

const InstanceContext = createContext<InstanceContextType>({
  instanceId: null,
  setInstanceId: () => {},
  instances: [],
  currentInstance: null,
  overview: null,
  loading: false,
  refreshInstances: () => {},
  refreshOverview: () => {},
  activeTab: 'dashboard',
  setActiveTab: () => {},
  executionWorkflowFilter: undefined,
  setExecutionWorkflowFilter: () => {},
  openExecutionsForWorkflow: () => {},
  inspectWorkflowId: null,
  setInspectWorkflowId: () => {},
  inspectExecutionId: null,
  setInspectExecutionId: () => {},
});

export const useCurrentInstance = () => useContext(InstanceContext);

export const InstanceProvider: React.FC<{
  children: React.ReactNode;
  initialInstanceId?: number | null;
  defaultTab?: string;
}> = ({ children, initialInstanceId = null, defaultTab = 'dashboard' }) => {
  const [instanceId, setInstanceId] = useState<number | null>(initialInstanceId);
  const [activeTab, setActiveTab] = useState<string>(defaultTab);
  const [executionWorkflowFilter, setExecutionWorkflowFilter] = useState<string | undefined>(undefined);
  const [inspectWorkflowId, setInspectWorkflowId] = useState<string | null>(null);
  const [inspectExecutionId, setInspectExecutionId] = useState<string | null>(null);

  const api = useApp().apiClient;
  const { data, loading, refresh } = useRequest(() =>
    api.resource('n8nInstances').list({ pageSize: 100, filter: { enabled: true } }),
  );

  const instances = useMemo<N8nInstanceItem[]>(() => {
    const body = data?.data as { data?: N8nInstanceItem[] } | N8nInstanceItem[] | undefined;
    if (Array.isArray(body)) return body;
    if (Array.isArray(body?.data)) return body.data;
    return [];
  }, [data]);

  useEffect(() => {
    if (initialInstanceId && instances.some((item) => Number(item.id) === Number(initialInstanceId))) {
      setInstanceId(Number(initialInstanceId));
      return;
    }
    if (
      instances.length > 0 &&
      (instanceId === null || !instances.some((item) => Number(item.id) === Number(instanceId)))
    ) {
      const defaultInst = instances.find((item) => item.isDefault);
      setInstanceId(defaultInst ? Number(defaultInst.id) : Number(instances[0].id));
    }
  }, [initialInstanceId, instances, instanceId]);

  const { data: overviewResp, refresh: refreshOverview } = useRequest(
    async () => {
      if (!instanceId) return null;
      return api.request({ url: 'n8nMonitoring:overview', params: { instanceId } });
    },
    { refreshDeps: [instanceId] },
  );

  const overview = useMemo<N8nOverviewSummary | null>(() => {
    const body = overviewResp?.data as { data?: N8nOverviewSummary } | N8nOverviewSummary | undefined;
    if (!body) return null;
    if ('instance' in body) return body;
    return body.data ?? null;
  }, [overviewResp]);

  const currentInstance = useMemo<N8nInstanceItem | null>(() => {
    const listed = instances.find((item) => Number(item.id) === Number(instanceId)) ?? null;
    if (!listed && !overview?.instance) return null;
    return {
      ...(listed ?? {}),
      ...(overview?.instance ?? {}),
    } as N8nInstanceItem;
  }, [instances, instanceId, overview?.instance]);

  const openExecutionsForWorkflow = useCallback((wfId: string) => {
    setExecutionWorkflowFilter(String(wfId));
    setActiveTab('executions');
  }, []);

  return (
    <InstanceContext.Provider
      value={{
        instanceId,
        setInstanceId,
        instances,
        currentInstance,
        overview,
        loading,
        refreshInstances: refresh,
        refreshOverview,
        activeTab,
        setActiveTab,
        executionWorkflowFilter,
        setExecutionWorkflowFilter,
        openExecutionsForWorkflow,
        inspectWorkflowId,
        setInspectWorkflowId,
        inspectExecutionId,
        setInspectExecutionId,
      }}
    >
      {children}
    </InstanceContext.Provider>
  );
};
