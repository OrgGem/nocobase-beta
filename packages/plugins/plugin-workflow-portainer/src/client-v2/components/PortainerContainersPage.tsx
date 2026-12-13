/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownOutlined,
  FileTextOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  Button,
  Card,
  Checkbox,
  Descriptions,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_LIST_PAGE_SIZE, PORTAINER_RESOURCE } from '../../shared/constants';
import type {
  ContainerControlOperation,
  PortainerContainersListResponse,
  PortainerContainerStatsBatchResponse,
  PortainerContainerSummary,
  PortainerEndpointSummary,
  PortainerInstanceSummary,
} from '../../shared/types';
import { useT } from '../locale';
import { formatBytes } from './StackDetailDrawer';

const STANDALONE_STACK_FILTER = '__standalone__';
const SEARCH_DEBOUNCE_MS = 300;

const CELL_CLAMP_STYLE: React.CSSProperties = {
  maxHeight: 66,
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
};

const SINGLE_LINE_TEXT_STYLE: React.CSSProperties = {
  display: 'block',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  minWidth: 0,
  maxWidth: '100%',
  lineHeight: '20px',
};

const TWO_LINE_CLAMP_STYLE: React.CSSProperties = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  wordBreak: 'break-all',
  lineHeight: '20px',
};

const SHOW_MORE_BTN_STYLE: React.CSSProperties = {
  padding: 0,
  height: 18,
  lineHeight: '18px',
  fontSize: 12,
  alignSelf: 'flex-start',
};

function getContainerRowKey(row: PortainerContainerSummary): string {
  return `${row.endpointId ?? 0}:${row.fullId || row.id}`;
}

function getContainerDetailPanelId(rowKey: string): string {
  return `portainer-container-detail-${rowKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

function extractErrorMsg(err: unknown, fallback: string): string {
  const errObj = err as { response?: { data?: { errors?: Array<{ message?: string }> } }; message?: string };
  return errObj?.response?.data?.errors?.[0]?.message || errObj?.message || fallback;
}

export function PortainerContainersPanel() {
  const t = useT();
  const api = useApp().apiClient;
  const headingId = useId();

  const [instances, setInstances] = useState<PortainerInstanceSummary[]>([]);
  const [selectedInstanceId, setSelectedInstanceId] = useState<number | undefined>(undefined);
  const [selectedEndpointId, setSelectedEndpointId] = useState<number | undefined>(undefined);
  const [stackFilter, setStackFilter] = useState<string | undefined>(undefined);
  const [serviceFilter, setServiceFilter] = useState<string | undefined>(undefined);
  const [stateFilter, setStateFilter] = useState<string>('all');
  const [networkFilter, setNetworkFilter] = useState<string | undefined>(undefined);
  const [imageFilter, setImageFilter] = useState<string | undefined>(undefined);
  const [volumeFilter, setVolumeFilter] = useState<string | undefined>(undefined);
  const [searchText, setSearchText] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [includeStats, setIncludeStats] = useState<boolean>(true);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);

  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_LIST_PAGE_SIZE);
  const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);

  const [listData, setListData] = useState<PortainerContainersListResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingStats, setLoadingStats] = useState<boolean>(false);
  const [controllingKey, setControllingKey] = useState<string | null>(null);

  const [removeTarget, setRemoveTarget] = useState<PortainerContainerSummary | null>(null);
  const [removeForce, setRemoveForce] = useState<boolean>(false);
  const [removeVolumes, setRemoveVolumes] = useState<boolean>(false);
  const [removing, setRemoving] = useState<boolean>(false);

  const [logContainer, setLogContainer] = useState<PortainerContainerSummary | null>(null);
  const [logTail, setLogTail] = useState<number>(100);
  const [logText, setLogText] = useState<string>('');
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [followContainerLogs, setFollowContainerLogs] = useState<boolean>(false);
  const logPreRef = useRef<HTMLPreElement | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const includeStatsRef = useRef<boolean>(includeStats);
  const listSeqRef = useRef<number>(0);
  const statsSeqRef = useRef<number>(0);

  useEffect(() => {
    includeStatsRef.current = includeStats;
  }, [includeStats]);

  useEffect(() => {
    const trimmed = searchText.trim();
    if (!trimmed) {
      setDebouncedSearch((prev) => {
        if (prev !== '') {
          setPage(1);
          setExpandedRowKeys([]);
        }
        return '';
      });
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== trimmed) {
          setPage(1);
          setExpandedRowKeys([]);
        }
        return trimmed;
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const toggleRowExpanded = useCallback((rowKey: string) => {
    setExpandedRowKeys((prev) => (prev.includes(rowKey) ? prev.filter((k) => k !== rowKey) : [...prev, rowKey]));
  }, []);

  const loadInstances = useCallback(async () => {
    try {
      const res = await api.request<{ data?: PortainerInstanceSummary[] }>({
        url: `${PORTAINER_RESOURCE}:listInstances`,
        method: 'get',
      });
      const instList = Array.isArray(res?.data?.data) ? res.data.data : [];
      setInstances(instList);
      if (instList.length > 0 && !selectedInstanceId) {
        const def = instList.find((item) => item.isDefault) ?? instList[0];
        setSelectedInstanceId(def.id);
      }
    } catch {
      setInstances([]);
    }
  }, [api, selectedInstanceId]);

  useEffect(() => {
    loadInstances();
  }, [loadInstances]);

  const hydratePageStats = useCallback(
    async (
      instanceId: number,
      containers: PortainerContainerSummary[],
      options?: { silent?: boolean; force?: boolean },
    ) => {
      const targets = containers.filter(
        (c) => c.state === 'running' && c.endpointId && (options?.force || typeof c.stats === 'undefined'),
      );
      if (targets.length === 0) {
        return;
      }

      statsSeqRef.current += 1;
      const reqSeq = statsSeqRef.current;
      if (!options?.silent) {
        setLoadingStats(true);
      }

      try {
        const res = await api.request<{ data?: PortainerContainerStatsBatchResponse }>({
          url: `${PORTAINER_RESOURCE}:getContainersStats`,
          method: 'post',
          data: {
            instanceId,
            items: targets.map((c) => ({
              endpointId: c.endpointId,
              containerId: c.fullId || c.id,
            })),
          },
        });
        if (statsSeqRef.current !== reqSeq || !includeStatsRef.current) {
          return;
        }
        const statsByKey = res?.data?.data?.statsByKey;
        if (!statsByKey) {
          return;
        }
        setListData((prev) => {
          if (!prev || prev.instanceId !== instanceId) {
            return prev;
          }
          return {
            ...prev,
            containers: prev.containers.map((c) => {
              if (!c.endpointId) {
                return c;
              }
              const fullKey = `${c.endpointId}:${c.fullId || c.id}`;
              const shortKey = `${c.endpointId}:${c.id}`;
              if (Object.prototype.hasOwnProperty.call(statsByKey, fullKey)) {
                return { ...c, stats: statsByKey[fullKey] ?? null };
              }
              if (Object.prototype.hasOwnProperty.call(statsByKey, shortKey)) {
                return { ...c, stats: statsByKey[shortKey] ?? null };
              }
              return c;
            }),
          };
        });
      } catch {
        // Live stats hydration is best-effort and must not block container management UI
      } finally {
        if (statsSeqRef.current === reqSeq && !options?.silent) {
          setLoadingStats(false);
        }
      }
    },
    [api],
  );

  const loadContainers = useCallback(
    async (options?: { silent?: boolean; refresh?: boolean }) => {
      if (!selectedInstanceId && instances.length === 0) {
        return;
      }
      if (options?.silent && inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
      listSeqRef.current += 1;
      const listSeq = listSeqRef.current;
      statsSeqRef.current += 1;
      setLoadingStats(false);

      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.request<{ data?: PortainerContainersListResponse }>({
          url: `${PORTAINER_RESOURCE}:listContainers`,
          method: 'get',
          params: {
            ...(selectedInstanceId ? { instanceId: selectedInstanceId } : {}),
            ...(selectedEndpointId ? { endpointId: selectedEndpointId } : {}),
            ...(stackFilter ? { stack: stackFilter } : {}),
            ...(serviceFilter ? { service: serviceFilter } : {}),
            containerState: stateFilter,
            ...(networkFilter ? { network: networkFilter } : {}),
            ...(imageFilter ? { image: imageFilter } : {}),
            ...(volumeFilter ? { volume: volumeFilter } : {}),
            ...(debouncedSearch ? { search: debouncedSearch } : {}),
            includeStats: 'false',
            ...(options?.refresh ? { refresh: 'true' } : {}),
            page,
            pageSize,
          },
        });
        if (listSeqRef.current !== listSeq) {
          return;
        }
        const data = res?.data?.data;
        if (data) {
          setListData(data);
          if (data.page !== page) {
            setPage(data.page);
          }
          if (includeStatsRef.current) {
            hydratePageStats(data.instanceId, data.containers, { silent: options?.silent });
          }
        }
      } catch (error) {
        if (!options?.silent && listSeqRef.current === listSeq) {
          message.error(extractErrorMsg(error, t('Failed to load containers from Portainer')));
        }
      } finally {
        if (listSeqRef.current === listSeq) {
          inFlightRef.current = false;
          if (!options?.silent) {
            setLoading(false);
          }
        }
      }
    },
    [
      api,
      debouncedSearch,
      hydratePageStats,
      imageFilter,
      instances.length,
      networkFilter,
      page,
      pageSize,
      selectedEndpointId,
      selectedInstanceId,
      serviceFilter,
      stackFilter,
      stateFilter,
      t,
      volumeFilter,
    ],
  );

  useEffect(() => {
    loadContainers();
  }, [loadContainers]);

  useEffect(() => {
    if (!autoRefresh) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      loadContainers({ silent: true, refresh: true });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadContainers]);

  const handleToggleIncludeStats = (checked: boolean) => {
    setIncludeStats(checked);
    includeStatsRef.current = checked;
    if (!checked) {
      statsSeqRef.current += 1;
      setLoadingStats(false);
      setListData((prev) =>
        prev
          ? {
              ...prev,
              containers: prev.containers.map((c) => ({ ...c, stats: undefined })),
            }
          : prev,
      );
      return;
    }
    if (listData) {
      hydratePageStats(listData.instanceId, listData.containers, { force: true });
    }
  };

  const fetchContainerLogs = useCallback(
    async (target: PortainerContainerSummary, tailLines: number, silent = false) => {
      const instId = listData?.instanceId ?? selectedInstanceId;
      const epId = target.endpointId ?? selectedEndpointId;
      if (!instId || !epId) {
        return;
      }
      if (!silent) {
        setLoadingLogs(true);
      }
      try {
        const res = await api.request<{ data?: { logs?: string } }>({
          url: `${PORTAINER_RESOURCE}:getContainerLogs`,
          method: 'get',
          params: {
            instanceId: instId,
            endpointId: epId,
            containerId: target.fullId || target.id,
            tail: tailLines,
          },
        });
        setLogText(String(res?.data?.data?.logs ?? ''));
      } catch (error) {
        if (!silent) {
          message.error(extractErrorMsg(error, t('Failed to fetch container logs')));
        }
      } finally {
        if (!silent) {
          setLoadingLogs(false);
        }
      }
    },
    [api, listData?.instanceId, selectedEndpointId, selectedInstanceId, t],
  );

  const openLogsModal = (container: PortainerContainerSummary) => {
    setLogContainer(container);
    setLogText('');
    setFollowContainerLogs(container.state === 'running');
    fetchContainerLogs(container, logTail);
  };

  useEffect(() => {
    if (!logContainer || !followContainerLogs) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      fetchContainerLogs(logContainer, logTail, true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [fetchContainerLogs, followContainerLogs, logContainer, logTail]);

  useEffect(() => {
    if (followContainerLogs && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight;
    }
  }, [followContainerLogs, logText]);

  const handleContainerAction = async (
    record: PortainerContainerSummary,
    operation: Exclude<ContainerControlOperation, 'remove'>,
  ) => {
    const instId = listData?.instanceId ?? selectedInstanceId;
    const epId = record.endpointId ?? selectedEndpointId;
    if (!instId || !epId) {
      return;
    }
    const actionKey = `${epId}:${record.id}:${operation}`;
    setControllingKey(actionKey);
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:controlContainer`,
        method: 'post',
        data: {
          instanceId: instId,
          endpointId: epId,
          containerId: record.fullId || record.id,
          operation,
        },
      });
      const label = record.name || record.id;
      if (operation === 'start') {
        message.success(t('Started container {{name}}', { name: label }));
      } else if (operation === 'stop') {
        message.success(t('Stopped container {{name}}', { name: label }));
      } else {
        message.success(t('Restarted container {{name}}', { name: label }));
      }
      await loadContainers({ refresh: true });
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to control container')));
    } finally {
      setControllingKey(null);
    }
  };

  const openRemoveModal = (record: PortainerContainerSummary) => {
    setRemoveTarget(record);
    setRemoveForce(record.state === 'running' || record.state === 'restarting' || record.state === 'paused');
    setRemoveVolumes(false);
  };

  const handleConfirmRemove = async () => {
    if (!removeTarget) return;
    const instId = listData?.instanceId ?? selectedInstanceId;
    const epId = removeTarget.endpointId ?? selectedEndpointId;
    if (!instId || !epId) return;

    setRemoving(true);
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:controlContainer`,
        method: 'post',
        data: {
          instanceId: instId,
          endpointId: epId,
          containerId: removeTarget.fullId || removeTarget.id,
          operation: 'remove',
          force: removeForce,
          removeVolumes,
        },
      });
      message.success(t('Removed container {{name}}', { name: removeTarget.name || removeTarget.id }));
      setRemoveTarget(null);
      await loadContainers({ refresh: true });
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to remove container')));
    } finally {
      setRemoving(false);
    }
  };

  const hasActiveFilters = Boolean(
    selectedEndpointId ||
      stackFilter ||
      serviceFilter ||
      stateFilter !== 'all' ||
      networkFilter ||
      imageFilter ||
      volumeFilter ||
      searchText.trim(),
  );

  const resetFilters = () => {
    setSelectedEndpointId(undefined);
    setStackFilter(undefined);
    setServiceFilter(undefined);
    setStateFilter('all');
    setNetworkFilter(undefined);
    setImageFilter(undefined);
    setVolumeFilter(undefined);
    setSearchText('');
    setDebouncedSearch('');
    setPage(1);
    setExpandedRowKeys([]);
  };

  const endpoints: PortainerEndpointSummary[] = listData?.endpoints ?? [];
  const filterOptions = listData?.filterOptions;
  const summary = listData?.summary;

  const columns: ColumnsType<PortainerContainerSummary> = [
    {
      title: t('Container / Service'),
      key: 'containerService',
      width: 220,
      render: (_val, record) => {
        const displayName = record.name || record.id;
        return (
          <div style={CELL_CLAMP_STYLE}>
            <Tooltip title={displayName}>
              <Typography.Text strong style={SINGLE_LINE_TEXT_STYLE}>
                {displayName}
              </Typography.Text>
            </Tooltip>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, overflow: 'hidden' }}>
              {record.service ? (
                <Tooltip title={record.service}>
                  <Tag
                    color="geekblue"
                    style={{
                      marginInlineEnd: 0,
                      maxWidth: 115,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {record.service}
                  </Tag>
                </Tooltip>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {t('No service label')}
                </Typography.Text>
              )}
              <Typography.Text code style={{ fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}>
                {record.id}
              </Typography.Text>
            </div>
          </div>
        );
      },
    },
    {
      title: t('State & Uptime'),
      key: 'state',
      width: 165,
      render: (_val, record) => {
        const tagColor =
          record.state === 'running'
            ? record.healthy
              ? 'success'
              : 'error'
            : record.state === 'restarting' || record.state === 'dead'
              ? 'error'
              : record.state === 'paused'
                ? 'warning'
                : 'default';
        return (
          <div style={CELL_CLAMP_STYLE}>
            <div>
              <Tag
                color={tagColor}
                style={{ marginInlineEnd: 0 }}
                icon={
                  record.state === 'running' && record.healthy ? (
                    <CheckCircleOutlined aria-hidden="true" />
                  ) : (
                    <CloseCircleOutlined aria-hidden="true" />
                  )
                }
              >
                {record.state}
              </Tag>
            </div>
            {record.status ? (
              <Tooltip title={record.status}>
                <Typography.Text type="secondary" style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12 }}>
                  {record.status}
                </Typography.Text>
              </Tooltip>
            ) : null}
          </div>
        );
      },
    },
    {
      title: t('Environment & Stack'),
      key: 'envStack',
      width: 185,
      render: (_val, record) => {
        const epLabel = record.endpointName
          ? `${record.endpointName} (#${record.endpointId ?? '-'})`
          : record.endpointId
            ? `#${record.endpointId}`
            : '-';
        const stackLabel = record.stackName || t('Standalone');
        return (
          <div style={CELL_CLAMP_STYLE}>
            <Tooltip title={epLabel}>
              <Tag
                color="cyan"
                style={{
                  marginInlineEnd: 0,
                  maxWidth: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  alignSelf: 'flex-start',
                }}
              >
                {epLabel}
              </Tag>
            </Tooltip>
            <Tooltip title={stackLabel}>
              <Tag
                color={record.stackName ? 'purple' : undefined}
                style={{
                  marginInlineEnd: 0,
                  maxWidth: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  alignSelf: 'flex-start',
                }}
              >
                {stackLabel}
              </Tag>
            </Tooltip>
          </div>
        );
      },
    },
    {
      title: t('CPU / Memory'),
      key: 'cpuMem',
      width: 185,
      render: (_val, record) => {
        if (record.stats) {
          const memLabel = `${formatBytes(record.stats.memUsageBytes)} / ${formatBytes(
            record.stats.memLimitBytes,
          )} (${record.stats.memPercent.toFixed(1)}%)`;
          return (
            <div style={CELL_CLAMP_STYLE}>
              <div style={{ lineHeight: '16px' }}>
                <Typography.Text style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12, lineHeight: '16px' }}>
                  {t('CPU')}: <Typography.Text strong>{record.stats.cpuPercent.toFixed(2)}%</Typography.Text>
                </Typography.Text>
                <Progress
                  percent={Math.min(100, Number(record.stats.cpuPercent.toFixed(1)))}
                  size="small"
                  showInfo={false}
                  style={{ marginBottom: 0, lineHeight: 1 }}
                  aria-label={`${t('CPU')} ${record.name || record.id}`}
                />
              </div>
              <div style={{ lineHeight: '16px' }}>
                <Tooltip title={memLabel}>
                  <Typography.Text style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12, lineHeight: '16px' }}>
                    {t('Memory')}: <Typography.Text strong>{formatBytes(record.stats.memUsageBytes)}</Typography.Text> (
                    {record.stats.memPercent.toFixed(1)}%)
                  </Typography.Text>
                </Tooltip>
                <Progress
                  percent={Math.min(100, Number(record.stats.memPercent.toFixed(1)))}
                  size="small"
                  showInfo={false}
                  style={{ marginBottom: 0, lineHeight: 1 }}
                  aria-label={`${t('Memory')} ${record.name || record.id}`}
                />
              </div>
            </div>
          );
        }
        if (includeStats && loadingStats && record.state === 'running') {
          return (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('Loading stats...')}
            </Typography.Text>
          );
        }
        return <Typography.Text type="secondary">-</Typography.Text>;
      },
    },
    {
      title: t('Network & IP / Ports'),
      key: 'networkPorts',
      width: 225,
      render: (_val, record) => {
        const rowKey = getContainerRowKey(record);
        const isExpanded = expandedRowKeys.includes(rowKey);
        const panelId = getContainerDetailPanelId(rowKey);
        const networks = record.networks ?? [];
        const ports = record.ports ?? [];

        const networkLabels =
          networks.length > 0
            ? networks.map((net) => (net.ipAddress ? `${net.name}: ${net.ipAddress}` : net.name))
            : record.ipAddresses && record.ipAddresses.length > 0
              ? [`IP: ${record.ipAddresses.join(', ')}`]
              : [];

        if (networkLabels.length === 0 && ports.length === 0) {
          return <Typography.Text type="secondary">-</Typography.Text>;
        }

        const primaryNet = networkLabels[0];
        const primaryPort = ports[0];
        const secondLineNet = !primaryPort && networkLabels.length > 1 ? networkLabels[1] : null;
        const secondLinePort = !primaryNet && ports.length > 1 ? ports[1] : null;

        const shownNets = (primaryNet ? 1 : 0) + (secondLineNet ? 1 : 0);
        const shownPorts = (primaryPort ? 1 : 0) + (secondLinePort ? 1 : 0);
        const hiddenCount = Math.max(0, networkLabels.length - shownNets) + Math.max(0, ports.length - shownPorts);

        return (
          <div style={CELL_CLAMP_STYLE}>
            {primaryNet ? (
              <Tooltip title={primaryNet}>
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    alignSelf: 'flex-start',
                  }}
                >
                  {primaryNet}
                </Tag>
              </Tooltip>
            ) : null}
            {secondLineNet ? (
              <Tooltip title={secondLineNet}>
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    alignSelf: 'flex-start',
                  }}
                >
                  {secondLineNet}
                </Tag>
              </Tooltip>
            ) : null}
            {primaryPort ? (
              <Tooltip title={primaryPort}>
                <Typography.Text code style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12 }}>
                  {primaryPort}
                </Typography.Text>
              </Tooltip>
            ) : null}
            {secondLinePort ? (
              <Tooltip title={secondLinePort}>
                <Typography.Text code style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12 }}>
                  {secondLinePort}
                </Typography.Text>
              </Tooltip>
            ) : null}
            {hiddenCount > 0 ? (
              <Button
                type="link"
                size="small"
                htmlType="button"
                aria-expanded={isExpanded}
                aria-controls={panelId}
                style={SHOW_MORE_BTN_STYLE}
                onClick={() => toggleRowExpanded(rowKey)}
              >
                {isExpanded ? t('Show less') : t('Show more (+{{count}})', { count: hiddenCount })}
              </Button>
            ) : null}
          </div>
        );
      },
    },
    {
      title: t('Image'),
      dataIndex: 'image',
      key: 'image',
      width: 215,
      render: (image: string, record) => {
        if (!image) {
          return <Typography.Text type="secondary">-</Typography.Text>;
        }
        const rowKey = getContainerRowKey(record);
        const isExpanded = expandedRowKeys.includes(rowKey);
        const panelId = getContainerDetailPanelId(rowKey);
        const hasLongImage = image.length > 48;
        return (
          <div style={CELL_CLAMP_STYLE}>
            <Tooltip title={image}>
              <Typography.Text code style={{ ...TWO_LINE_CLAMP_STYLE, fontSize: 12 }}>
                {image}
              </Typography.Text>
            </Tooltip>
            {hasLongImage ? (
              <Button
                type="link"
                size="small"
                htmlType="button"
                aria-expanded={isExpanded}
                aria-controls={panelId}
                style={SHOW_MORE_BTN_STYLE}
                onClick={() => toggleRowExpanded(rowKey)}
              >
                {isExpanded ? t('Show less') : t('Show more')}
              </Button>
            ) : null}
          </div>
        );
      },
    },
    {
      title: t('Volumes'),
      key: 'volumes',
      width: 225,
      render: (_val, record) => {
        const mounts = record.mounts ?? [];
        if (mounts.length === 0) {
          return <Typography.Text type="secondary">-</Typography.Text>;
        }
        const rowKey = getContainerRowKey(record);
        const isExpanded = expandedRowKeys.includes(rowKey);
        const panelId = getContainerDetailPanelId(rowKey);
        const visibleMounts = mounts.slice(0, 2);
        const hiddenCount = mounts.length - visibleMounts.length;
        return (
          <div style={CELL_CLAMP_STYLE}>
            {visibleMounts.map((m) => {
              const src = m.name || m.source || m.type;
              const fullMount = `${src} -> ${m.destination}${m.rw ? '' : ' (RO)'}`;
              return (
                <div
                  key={`${src}-${m.destination}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, maxWidth: '100%' }}
                >
                  <Tooltip title={fullMount}>
                    <Typography.Text style={{ ...SINGLE_LINE_TEXT_STYLE, fontSize: 12 }}>
                      <Typography.Text code style={{ fontSize: 12 }}>
                        {src}
                      </Typography.Text>{' '}
                      {'->'} {m.destination}
                    </Typography.Text>
                  </Tooltip>
                  {!m.rw ? (
                    <Tag color="orange" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                      RO
                    </Tag>
                  ) : null}
                </div>
              );
            })}
            {hiddenCount > 0 ? (
              <Button
                type="link"
                size="small"
                htmlType="button"
                aria-expanded={isExpanded}
                aria-controls={panelId}
                style={SHOW_MORE_BTN_STYLE}
                onClick={() => toggleRowExpanded(rowKey)}
              >
                {isExpanded ? t('Show less') : t('Show more (+{{count}})', { count: hiddenCount })}
              </Button>
            ) : null}
          </div>
        );
      },
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 285,
      fixed: 'right',
      render: (_val, record) => {
        const label = record.name || record.id;
        const epId = record.endpointId ?? selectedEndpointId;
        const isRunning = record.state === 'running';
        const canStop = isRunning || record.state === 'restarting' || record.state === 'paused';
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              htmlType="button"
              disabled={isRunning || !epId}
              loading={controllingKey === `${epId}:${record.id}:start`}
              icon={<PlayCircleOutlined aria-hidden="true" />}
              aria-label={`${t('Start')} ${label}`}
              onClick={() => {
                handleContainerAction(record, 'start');
              }}
            >
              {t('Start')}
            </Button>
            <Popconfirm
              title={t('Stop container {{name}}?', { name: label })}
              disabled={!canStop || !epId}
              onConfirm={() => {
                handleContainerAction(record, 'stop');
              }}
            >
              <Button
                size="small"
                htmlType="button"
                disabled={!canStop || !epId}
                loading={controllingKey === `${epId}:${record.id}:stop`}
                icon={<PauseCircleOutlined aria-hidden="true" />}
                aria-label={`${t('Stop')} ${label}`}
              >
                {t('Stop')}
              </Button>
            </Popconfirm>
            <Popconfirm
              title={t('Restart container {{name}}?', { name: label })}
              disabled={!epId}
              onConfirm={() => {
                handleContainerAction(record, 'restart');
              }}
            >
              <Button
                size="small"
                htmlType="button"
                disabled={!epId}
                loading={controllingKey === `${epId}:${record.id}:restart`}
                icon={<SyncOutlined aria-hidden="true" />}
                aria-label={`${t('Restart')} ${label}`}
              >
                {t('Restart')}
              </Button>
            </Popconfirm>
            <Button
              size="small"
              htmlType="button"
              disabled={!epId}
              icon={<FileTextOutlined aria-hidden="true" />}
              aria-label={`${t('Logs')} ${label}`}
              onClick={() => openLogsModal(record)}
            >
              {t('Logs')}
            </Button>
            <Button
              size="small"
              danger
              htmlType="button"
              disabled={!epId}
              icon={<DeleteOutlined aria-hidden="true" />}
              aria-label={`${t('Remove')} ${label}`}
              onClick={() => openRemoveModal(record)}
            >
              {t('Remove')}
            </Button>
          </Space>
        );
      },
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <div role="search" aria-label={t('Filter containers')}>
        <Flex gap="small" wrap="wrap" align="center" justify="space-between">
          <Flex gap="small" wrap="wrap" align="center" style={{ flex: 1 }}>
            <Select<number>
              style={{ minWidth: 185 }}
              placeholder={t('Portainer instance')}
              aria-label={t('Portainer instance')}
              value={selectedInstanceId}
              options={instances.map((inst) => ({
                value: inst.id,
                label: inst.isDefault ? `${inst.name} (${t('Default')})` : inst.name,
              }))}
              onChange={(instId) => {
                setSelectedInstanceId(instId);
                resetFilters();
              }}
            />

            <Select<number>
              allowClear
              style={{ minWidth: 195 }}
              placeholder={t('All environments (Endpoints)')}
              aria-label={t('Environment (Endpoint)')}
              value={selectedEndpointId}
              options={endpoints.map((ep) => ({
                value: ep.id,
                label: `${ep.name} (#${ep.id})`,
              }))}
              onChange={(epId) => {
                setSelectedEndpointId(epId);
                setPage(1);
              }}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 170 }}
              placeholder={t('Filter by Stack')}
              aria-label={t('Filter by Stack')}
              value={stackFilter}
              options={[
                { value: STANDALONE_STACK_FILTER, label: t('Standalone (No Stack)') },
                ...(filterOptions?.stacks ?? []).map((st) => ({ value: st, label: st })),
              ]}
              onChange={(val) => {
                setStackFilter(val);
                setPage(1);
              }}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 160 }}
              placeholder={t('Filter by Service')}
              aria-label={t('Filter by Service')}
              value={serviceFilter}
              options={(filterOptions?.services ?? []).map((svc) => ({ value: svc, label: svc }))}
              onChange={(val) => {
                setServiceFilter(val);
                setPage(1);
              }}
            />

            <Select<string>
              style={{ minWidth: 155 }}
              aria-label={t('Filter by State')}
              value={stateFilter}
              options={[
                { value: 'all', label: t('All states') },
                { value: 'running', label: t('Running') },
                { value: 'stopped', label: t('Stopped / Not running') },
                { value: 'exited', label: t('Exited') },
                { value: 'unhealthy', label: t('Unhealthy') },
                { value: 'restarting', label: t('Restarting') },
                { value: 'paused', label: t('Paused') },
                { value: 'created', label: t('Created') },
                { value: 'dead', label: t('Dead') },
              ]}
              onChange={(val) => {
                setStateFilter(val);
                setPage(1);
              }}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 160 }}
              placeholder={t('Filter by Network')}
              aria-label={t('Filter by Network')}
              value={networkFilter}
              options={(filterOptions?.networks ?? []).map((net) => ({ value: net, label: net }))}
              onChange={(val) => {
                setNetworkFilter(val);
                setPage(1);
              }}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 185 }}
              placeholder={t('Filter by Image')}
              aria-label={t('Filter by Image')}
              value={imageFilter}
              options={(filterOptions?.images ?? []).map((img) => ({ value: img, label: img }))}
              onChange={(val) => {
                setImageFilter(val);
                setPage(1);
              }}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 175 }}
              placeholder={t('Filter by Volume')}
              aria-label={t('Filter by Volume')}
              value={volumeFilter}
              options={(filterOptions?.volumes ?? []).map((vol) => ({ value: vol, label: vol }))}
              onChange={(val) => {
                setVolumeFilter(val);
                setPage(1);
              }}
            />

            <Input
              allowClear
              style={{ width: 230 }}
              placeholder={t('Search container, IP, port, volume...')}
              aria-label={t('Search container, IP, port, volume...')}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
              }}
            />
          </Flex>

          <Space size="small" wrap>
            <Space size={6}>
              <Switch
                size="small"
                checked={includeStats}
                aria-label={t('Load live CPU and Memory stats')}
                onChange={handleToggleIncludeStats}
              />
              <Typography.Text style={{ fontSize: 12 }}>{t('Live CPU/Mem')}</Typography.Text>
            </Space>
            <Space size={6}>
              <Switch
                size="small"
                checked={autoRefresh}
                aria-label={t('Auto-refresh containers (10s)')}
                onChange={(checked) => setAutoRefresh(checked)}
              />
              <Typography.Text style={{ fontSize: 12 }}>{t('Auto-refresh (10s)')}</Typography.Text>
            </Space>
            {hasActiveFilters ? (
              <Button htmlType="button" icon={<ClearOutlined aria-hidden="true" />} onClick={resetFilters}>
                {t('Reset filters')}
              </Button>
            ) : null}
            <Button
              htmlType="button"
              icon={<ReloadOutlined aria-hidden="true" />}
              loading={loading}
              onClick={() => {
                loadContainers({ refresh: true });
              }}
            >
              {t('Refresh')}
            </Button>
          </Space>
        </Flex>
      </div>

      <Flex gap="small" wrap="wrap">
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic title={t('Total Containers')} value={summary?.totalCount ?? 0} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('Matching filter')}: {summary?.filteredCount ?? 0}
          </Typography.Text>
        </Card>
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic title={t('Running')} value={summary?.runningCount ?? 0} valueStyle={{ color: '#389e0d' }} />
        </Card>
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic title={t('Stopped / Exited')} value={summary?.stoppedCount ?? 0} />
        </Card>
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic
            title={t('Unhealthy / Restarting')}
            value={summary?.unhealthyCount ?? 0}
            valueStyle={{ color: (summary?.unhealthyCount ?? 0) > 0 ? '#cf1322' : undefined }}
          />
        </Card>
      </Flex>

      <div>
        <Typography.Title level={5} id={headingId} style={{ marginTop: 0, marginBottom: 8 }}>
          {t('Containers')}
        </Typography.Title>
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={headingId}
          style={{ overflowX: 'auto', maxInlineSize: '100%' }}
        >
          <Table<PortainerContainerSummary>
            rowKey={getContainerRowKey}
            size="small"
            loading={loading}
            columns={columns}
            dataSource={listData?.containers ?? []}
            scroll={{ x: 'max-content' }}
            expandable={{
              expandedRowKeys,
              columnWidth: 36,
              onExpand: (_expanded, record) => toggleRowExpanded(getContainerRowKey(record)),
              expandIcon: ({ expanded, onExpand, record }) => {
                const label = record.name || record.id;
                const rowKey = getContainerRowKey(record);
                return (
                  <Tooltip title={expanded ? t('Collapse details') : t('Expand details')}>
                    <Button
                      size="small"
                      type="text"
                      htmlType="button"
                      icon={expanded ? <DownOutlined aria-hidden="true" /> : <RightOutlined aria-hidden="true" />}
                      aria-expanded={expanded}
                      aria-controls={getContainerDetailPanelId(rowKey)}
                      aria-label={`${expanded ? t('Collapse details') : t('Expand details')} ${label}`}
                      onClick={(event) => onExpand(record, event)}
                      style={{ paddingInline: 4 }}
                    />
                  </Tooltip>
                );
              },
              expandedRowRender: (record, _index, _indent, expanded) => {
                if (!expanded) {
                  return null;
                }
                const rowKey = getContainerRowKey(record);
                const networks = record.networks ?? [];
                const ports = record.ports ?? [];
                const mounts = record.mounts ?? [];
                return (
                  <div id={getContainerDetailPanelId(rowKey)} style={{ padding: '4px 8px' }}>
                    <Descriptions size="small" bordered column={{ xs: 1, sm: 2, lg: 3 }}>
                      <Descriptions.Item label={t('Full ID')}>
                        <Typography.Text code style={{ wordBreak: 'break-all', fontSize: 12 }}>
                          {record.fullId || record.id}
                        </Typography.Text>
                      </Descriptions.Item>
                      <Descriptions.Item label={t('Image')}>
                        <Space direction="vertical" size={2}>
                          <Typography.Text code style={{ wordBreak: 'break-all', fontSize: 12 }}>
                            {record.image || '-'}
                          </Typography.Text>
                          {record.imageId ? (
                            <Typography.Text type="secondary" style={{ wordBreak: 'break-all', fontSize: 12 }}>
                              {record.imageId}
                            </Typography.Text>
                          ) : null}
                        </Space>
                      </Descriptions.Item>
                      <Descriptions.Item label={t('Created at')}>
                        {record.created ? new Date(record.created * 1000).toLocaleString() : '-'}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('Networks')} span={2}>
                        {networks.length > 0 ? (
                          <Space size={4} wrap>
                            {networks.map((net) => (
                              <Tag key={`${net.name}-${net.ipAddress ?? ''}`}>
                                {net.ipAddress ? `${net.name}: ${net.ipAddress}` : net.name}
                              </Tag>
                            ))}
                          </Space>
                        ) : record.ipAddresses && record.ipAddresses.length > 0 ? (
                          record.ipAddresses.join(', ')
                        ) : (
                          '-'
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('Ports')}>
                        {ports.length > 0 ? (
                          <Space size={4} wrap>
                            {ports.map((p) => (
                              <Typography.Text key={p} code style={{ fontSize: 12 }}>
                                {p}
                              </Typography.Text>
                            ))}
                          </Space>
                        ) : (
                          '-'
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('Volumes')} span={3}>
                        {mounts.length > 0 ? (
                          <Space direction="vertical" size={4} style={{ width: '100%' }}>
                            {mounts.map((m) => {
                              const src = m.name || m.source || m.type;
                              return (
                                <Space key={`${src}-${m.destination}`} size={4} wrap>
                                  <Tag>{m.type}</Tag>
                                  <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>
                                    {src}
                                  </Typography.Text>
                                  <span>{'->'}</span>
                                  <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>
                                    {m.destination}
                                  </Typography.Text>
                                  <Tag color={m.rw ? 'green' : 'orange'}>{m.rw ? 'RW' : 'RO'}</Tag>
                                </Space>
                              );
                            })}
                          </Space>
                        ) : (
                          '-'
                        )}
                      </Descriptions.Item>
                      {record.stats ? (
                        <Descriptions.Item label={t('Live Metrics')} span={3}>
                          <Space size="middle" wrap>
                            <span>
                              {t('CPU')}: <strong>{record.stats.cpuPercent.toFixed(2)}%</strong>
                            </span>
                            <span>
                              {t('Memory')}:{' '}
                              <strong>
                                {formatBytes(record.stats.memUsageBytes)} / {formatBytes(record.stats.memLimitBytes)}
                              </strong>{' '}
                              ({record.stats.memPercent.toFixed(1)}%)
                            </span>
                            <span>
                              {t('Network I/O')}: {formatBytes(record.stats.netRxBytes)} /{' '}
                              {formatBytes(record.stats.netTxBytes)}
                            </span>
                            <span>
                              {t('Block I/O')}: {formatBytes(record.stats.blockReadBytes)} /{' '}
                              {formatBytes(record.stats.blockWriteBytes)}
                            </span>
                            <span>
                              {t('PIDs')}: {record.stats.pids}
                            </span>
                          </Space>
                        </Descriptions.Item>
                      ) : null}
                    </Descriptions>
                  </div>
                );
              },
            }}
            pagination={{
              current: listData?.page ?? page,
              pageSize: listData?.pageSize ?? pageSize,
              total: summary?.filteredCount ?? 0,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '30', '50'],
              onChange: (nextPage, nextPageSize) => {
                setExpandedRowKeys([]);
                if (nextPageSize !== pageSize) {
                  setPageSize(nextPageSize);
                  setPage(1);
                } else {
                  setPage(nextPage);
                }
              },
            }}
            locale={{ emptyText: <Empty description={t('No containers found matching current filter')} /> }}
          />
        </div>
      </div>

      <Modal
        open={Boolean(removeTarget)}
        title={t('Remove Container')}
        onCancel={() => setRemoveTarget(null)}
        destroyOnClose
        footer={
          <Flex justify="flex-end" gap="small">
            <Button htmlType="button" onClick={() => setRemoveTarget(null)}>
              {t('Cancel')}
            </Button>
            <Button
              type="primary"
              danger
              htmlType="button"
              loading={removing}
              icon={<DeleteOutlined aria-hidden="true" />}
              onClick={() => {
                handleConfirmRemove();
              }}
            >
              {t('Remove')}
            </Button>
          </Flex>
        }
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text>
            {t('Are you sure you want to remove container {{name}}?', {
              name: removeTarget?.name || removeTarget?.id || '',
            })}
          </Typography.Text>
          <Checkbox checked={removeForce} onChange={(e) => setRemoveForce(e.target.checked)}>
            {t('Force remove even if container is currently running')}
          </Checkbox>
          <Checkbox checked={removeVolumes} onChange={(e) => setRemoveVolumes(e.target.checked)}>
            {t('Remove anonymous volumes associated with this container')}
          </Checkbox>
        </Space>
      </Modal>

      <Modal
        open={Boolean(logContainer)}
        width={860}
        destroyOnClose
        title={
          <Space size="small">
            <FileTextOutlined aria-hidden="true" />
            <span>
              {t('Container Logs')} — {logContainer?.name || logContainer?.id || ''}
            </span>
          </Space>
        }
        onCancel={() => {
          setFollowContainerLogs(false);
          setLogContainer(null);
        }}
        footer={
          <Flex justify="space-between" align="center" wrap="wrap" gap="small">
            <Space size="middle" wrap>
              <Space size={6}>
                <Switch
                  size="small"
                  checked={followContainerLogs}
                  aria-label={t('Follow live logs')}
                  onChange={(checked) => setFollowContainerLogs(checked)}
                />
                <Typography.Text style={{ fontSize: 12 }}>{t('Follow live (3s)')}</Typography.Text>
              </Space>
              <Space size="small">
                <Typography.Text type="secondary">{t('Tail lines')}:</Typography.Text>
                <Select<number>
                  size="small"
                  style={{ width: 110 }}
                  value={logTail}
                  aria-label={t('Tail lines')}
                  options={[
                    { value: 50, label: '50' },
                    { value: 100, label: '100' },
                    { value: 300, label: '300' },
                    { value: 500, label: '500' },
                    { value: 1000, label: '1000' },
                  ]}
                  onChange={(nextTail) => {
                    setLogTail(nextTail);
                    if (logContainer) {
                      fetchContainerLogs(logContainer, nextTail);
                    }
                  }}
                />
              </Space>
            </Space>
            <Space>
              <Button
                htmlType="button"
                icon={<ReloadOutlined aria-hidden="true" />}
                loading={loadingLogs}
                onClick={() => {
                  if (logContainer) {
                    fetchContainerLogs(logContainer, logTail);
                  }
                }}
              >
                {t('Refresh')}
              </Button>
              <Button
                type="primary"
                htmlType="button"
                onClick={() => {
                  setFollowContainerLogs(false);
                  setLogContainer(null);
                }}
              >
                {t('Close')}
              </Button>
            </Space>
          </Flex>
        }
      >
        <pre
          ref={logPreRef}
          tabIndex={0}
          role="region"
          aria-label={t('Container Logs')}
          style={{
            margin: 0,
            padding: 12,
            minHeight: 280,
            maxHeight: 520,
            overflow: 'auto',
            borderRadius: 6,
            background: '#141414',
            color: '#e6f4ff',
            fontSize: 12,
            lineHeight: 1.55,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {loadingLogs && !logText ? `${t('Loading')}...` : logText || t('No log output')}
        </pre>
      </Modal>
    </Space>
  );
}

export function PortainerContainersPage() {
  const t = useT();
  return (
    <div style={{ padding: 24 }}>
      <Card title={t('Portainer Containers')}>
        <PortainerContainersPanel />
      </Card>
    </div>
  );
}

export default PortainerContainersPage;
