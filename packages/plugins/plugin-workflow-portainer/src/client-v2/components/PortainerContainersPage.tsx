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
  FileTextOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  Button,
  Card,
  Checkbox,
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
import { PORTAINER_RESOURCE } from '../../shared/constants';
import type {
  ContainerControlOperation,
  PortainerContainersListResponse,
  PortainerContainerSummary,
  PortainerEndpointSummary,
  PortainerInstanceSummary,
} from '../../shared/types';
import { useT } from '../locale';
import { formatBytes } from './StackDetailDrawer';

const STANDALONE_STACK_FILTER = '__standalone__';

function formatCompactImageRef(image: string): string {
  if (!image) return '-';
  return image
    .replace(/@sha256:([a-f0-9]{12})[a-f0-9]{12,}/i, '@sha256:$1…')
    .replace(/^sha256:([a-f0-9]{12})[a-f0-9]{12,}/i, 'sha256:$1…');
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
  const [includeStats, setIncludeStats] = useState<boolean>(true);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);

  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(15);

  const [listData, setListData] = useState<PortainerContainersListResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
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

  const loadContainers = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!selectedInstanceId && instances.length === 0) {
        return;
      }
      if (options?.silent && inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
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
            ...(searchText.trim() ? { search: searchText.trim() } : {}),
            includeStats: includeStats ? 'true' : 'false',
            page,
            pageSize,
          },
        });
        const data = res?.data?.data;
        if (data) {
          setListData(data);
          if (data.page !== page) {
            setPage(data.page);
          }
        }
      } catch (error) {
        if (!options?.silent) {
          message.error(extractErrorMsg(error, t('Failed to load containers from Portainer')));
        }
      } finally {
        inFlightRef.current = false;
        if (!options?.silent) {
          setLoading(false);
        }
      }
    },
    [
      api,
      imageFilter,
      includeStats,
      instances.length,
      networkFilter,
      page,
      pageSize,
      searchText,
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
      loadContainers({ silent: true });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadContainers]);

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
      await loadContainers();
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
      await loadContainers();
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
    setPage(1);
  };

  const endpoints: PortainerEndpointSummary[] = listData?.endpoints ?? [];
  const filterOptions = listData?.filterOptions;
  const summary = listData?.summary;

  const columns: ColumnsType<PortainerContainerSummary> = [
    {
      title: t('Container / Service'),
      key: 'containerService',
      width: 220,
      render: (_val, record) => (
        <Space direction="vertical" size={2}>
          <Typography.Text strong>{record.name || record.id}</Typography.Text>
          <Space size={4} wrap>
            {record.service ? (
              <Tag color="geekblue">{record.service}</Tag>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('No service label')}
              </Typography.Text>
            )}
            <Typography.Text code style={{ fontSize: 12 }}>
              {record.id}
            </Typography.Text>
          </Space>
        </Space>
      ),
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
          <Space direction="vertical" size={2}>
            <Tag
              color={tagColor}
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
            {record.status ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {record.status}
              </Typography.Text>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: t('Environment & Stack'),
      key: 'envStack',
      width: 185,
      render: (_val, record) => (
        <Space direction="vertical" size={4}>
          <Tag color="cyan">
            {record.endpointName
              ? `${record.endpointName} (#${record.endpointId ?? '-'})`
              : record.endpointId
                ? `#${record.endpointId}`
                : '-'}
          </Tag>
          {record.stackName ? <Tag color="purple">{record.stackName}</Tag> : <Tag>{t('Standalone')}</Tag>}
        </Space>
      ),
    },
    {
      title: t('CPU / Memory'),
      key: 'cpuMem',
      width: 185,
      render: (_val, record) =>
        record.stats ? (
          <Space direction="vertical" size={2} style={{ width: '100%' }}>
            <div>
              <Typography.Text style={{ fontSize: 12 }}>
                {t('CPU')}: <Typography.Text strong>{record.stats.cpuPercent.toFixed(2)}%</Typography.Text>
              </Typography.Text>
              <Progress
                percent={Math.min(100, Number(record.stats.cpuPercent.toFixed(1)))}
                size="small"
                showInfo={false}
                aria-label={`${t('CPU')} ${record.name || record.id}`}
              />
            </div>
            <div>
              <Typography.Text style={{ fontSize: 12 }}>
                {t('Memory')}: <Typography.Text strong>{formatBytes(record.stats.memUsageBytes)}</Typography.Text> /{' '}
                {formatBytes(record.stats.memLimitBytes)} ({record.stats.memPercent.toFixed(1)}%)
              </Typography.Text>
              <Progress
                percent={Math.min(100, Number(record.stats.memPercent.toFixed(1)))}
                size="small"
                showInfo={false}
                aria-label={`${t('Memory')} ${record.name || record.id}`}
              />
            </div>
          </Space>
        ) : (
          <Typography.Text type="secondary">-</Typography.Text>
        ),
    },
    {
      title: t('Network & IP / Ports'),
      key: 'networkPorts',
      width: 220,
      render: (_val, record) => {
        const networks = record.networks ?? [];
        const ports = record.ports ?? [];
        return (
          <Space direction="vertical" size={4}>
            {networks.length > 0 ? (
              <Space size={4} wrap>
                {networks.map((net) => (
                  <Tag key={`${net.name}-${net.ipAddress ?? ''}`} style={{ marginInlineEnd: 0 }}>
                    {net.ipAddress ? `${net.name}: ${net.ipAddress}` : net.name}
                  </Tag>
                ))}
              </Space>
            ) : record.ipAddresses && record.ipAddresses.length > 0 ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                IP: {record.ipAddresses.join(', ')}
              </Typography.Text>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                -
              </Typography.Text>
            )}
            {ports.length > 0 ? (
              <Space size={4} wrap>
                {ports.map((p) => (
                  <Typography.Text key={p} code style={{ fontSize: 12 }}>
                    {p}
                  </Typography.Text>
                ))}
              </Space>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: t('Image'),
      dataIndex: 'image',
      key: 'image',
      width: 210,
      render: (image: string) => {
        const compact = formatCompactImageRef(image);
        const node = (
          <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>
            {compact}
          </Typography.Text>
        );
        return compact !== image && image ? <Tooltip title={image}>{node}</Tooltip> : node;
      },
    },
    {
      title: t('Volumes'),
      key: 'volumes',
      width: 220,
      render: (_val, record) => {
        const mounts = record.mounts ?? [];
        if (mounts.length === 0) {
          return <Typography.Text type="secondary">-</Typography.Text>;
        }
        const visibleMounts = mounts.slice(0, 2);
        const hiddenCount = mounts.length - visibleMounts.length;
        return (
          <Space direction="vertical" size={2}>
            {visibleMounts.map((m) => {
              const src = m.name || m.source || m.type;
              return (
                <Space key={`${src}-${m.destination}`} size={4} wrap>
                  <Typography.Text style={{ fontSize: 12 }}>
                    <Typography.Text code style={{ fontSize: 12 }}>
                      {src}
                    </Typography.Text>{' '}
                    {'->'} {m.destination}
                  </Typography.Text>
                  {!m.rw ? <Tag color="orange">RO</Tag> : null}
                </Space>
              );
            })}
            {hiddenCount > 0 ? (
              <Tooltip
                title={mounts
                  .slice(2)
                  .map((m) => `${m.name || m.source || m.type} -> ${m.destination}${m.rw ? '' : ' (ro)'}`)
                  .join('\n')}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  +{hiddenCount} {t('more')}
                </Typography.Text>
              </Tooltip>
            ) : null}
          </Space>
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
                setPage(1);
              }}
            />
          </Flex>

          <Space size="small" wrap>
            <Space size={6}>
              <Switch
                size="small"
                checked={includeStats}
                aria-label={t('Load live CPU and Memory stats')}
                onChange={(checked) => setIncludeStats(checked)}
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
                loadContainers();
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
            rowKey={(row) => `${row.endpointId ?? 0}:${row.fullId || row.id}`}
            size="small"
            loading={loading}
            columns={columns}
            dataSource={listData?.containers ?? []}
            scroll={{ x: 'max-content' }}
            pagination={{
              current: listData?.page ?? page,
              pageSize: listData?.pageSize ?? pageSize,
              total: summary?.filteredCount ?? 0,
              showSizeChanger: true,
              pageSizeOptions: ['10', '15', '25', '50'],
              onChange: (nextPage, nextPageSize) => {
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
