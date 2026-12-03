/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Tag,
  InputNumber,
  Popconfirm,
  message,
  Modal,
  Typography,
  Alert,
  Spin,
  Tooltip,
  Badge,
  Row,
  Col,
  Form,
  Input,
  Select,
  Switch,
} from 'antd';
import {
  PlayCircleOutlined,
  PauseCircleOutlined,
  DeleteOutlined,
  FileTextOutlined,
  ReloadOutlined,
  ExpandAltOutlined,
  ShrinkOutlined,
  CloudServerOutlined,
  ApiOutlined,
  SettingOutlined,
  SaveOutlined,
  PlusOutlined,
  EditOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useT } from './utils';
import {
  getCommonWorkerProcesses,
  getWorkerProcessDefinition,
  normalizeWorkerMode,
  resolveWorkerProcessName,
  workerModeTokens,
  WORKER_PROCESS_DEFINITIONS,
} from '../shared/worker-processes';

const { Text, Title } = Typography;

interface ContainerInfo {
  id: string;
  name: string;
  status: string;
  image: string;
  createdAt: string;
  cpu?: number;
  memory?: number;
}

interface StackInfo {
  id: number;
  name: string;
  adapter: string;
  image: string;
  command?: string;
  envVars?: Record<string, string>;
  workerMode?: string;
  resourceLimits?: Record<string, string>;
  replicas: number;
  desiredReplicas: number;
  enabled: boolean;
  namespace?: string;
  deploymentName?: string;
  serviceAccountName?: string;
  imagePullPolicy?: string;
  k8sContainerName?: string;
  k8sEnv?: Record<string, any>[];
  k8sEnvFrom?: Record<string, any>[];
  k8sVolumeMounts?: Record<string, any>[];
  k8sVolumes?: Record<string, any>[];
  dockerSecurityOpt?: string[];
  dockerCapAdd?: string[];
  dockerCapDrop?: string[];
  k8sSecurityContext?: Record<string, any>;
  k8sPodSecurityContext?: Record<string, any>;
}

interface DiscoveredQueue {
  name: string;
  label: string;
  description: string;
  type: 'event-queue' | 'redis-list' | 'db-poll';
  pending: number | null;
  workerProcessName?: string;
}

interface OrchestratorSettingsValues {
  adapterType?: string;
  dockerSocketPath?: string;
  dockerHost?: string;
  k8sNamespace?: string;
  k8sKubeconfig?: string;
  workerLabelSelector?: string;
}

interface PingResult {
  adapter: string;
  connected: boolean;
  leader?: boolean;
  leaderId?: string;
  leaderDisabledReason?: string;
}

export function isAdapterConfigured(adapterType?: string): boolean {
  return Boolean(adapterType && adapterType !== 'none');
}

const DEFAULT_WORKER_MODE = '*';

const COMMON_WORKER_MODES = getCommonWorkerProcesses();
const ALL_WORKER_MODE = { name: '*', label: 'All processes', description: 'Consume every worker process' };

const DEFAULT_WORKER_ENV = {
  APP_PORT: '13000',
};

const DEFAULT_K8S_ENV_FROM = [
  { configMapRef: { name: 'nocobase-config' } },
  { secretRef: { name: 'nocobase-secret' } },
];

const DEFAULT_K8S_VOLUME_MOUNTS = [
  { name: 'app-storage', mountPath: '/app/nocobase/storage' },
  { name: 'script-volume', mountPath: '/hotfix-license.js', subPath: 'hotfix-license.js' },
];

const DEFAULT_K8S_VOLUMES = [
  { name: 'app-storage', persistentVolumeClaim: { claimName: 'app-storage' } },
  { name: 'script-volume', configMap: { name: 'nocobase-scripts' } },
];

const STATUS_COLORS: Record<string, string> = {
  running: 'green',
  stopped: 'orange',
  exited: 'red',
  pending: 'blue',
  creating: 'cyan',
  error: 'red',
};

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function formatAge(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function jsonText(value: any, fallback: any): string {
  return JSON.stringify(value ?? fallback, null, 2);
}

function parseJsonText(value: string | undefined, fallback: any, label: string) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error(`${label} must be valid JSON`);
  }
}

function splitWorkerMode(value?: string): string[] {
  return workerModeTokens(value);
}

function getStackWorkerMode(stack?: StackInfo | null, fallback = '*'): string {
  return normalizeWorkerMode(stack?.workerMode || stack?.envVars?.WORKER_MODE || fallback) || '';
}

function shortWorkerMode(workerMode: string): string {
  if (workerMode.length <= 46) {
    return workerMode;
  }
  return `${workerMode.slice(0, 43)}...`;
}

function stackToFormValues(stack?: StackInfo | null) {
  if (!stack) {
    return {
      name: 'app-workers',
      adapter: 'kubernetes',
      image: '',
      command: '',
      workerMode: splitWorkerMode(DEFAULT_WORKER_MODE),
      envVars: jsonText(DEFAULT_WORKER_ENV, {}),
      resourceLimits: jsonText({ memory: '1536Mi' }, {}),
      desiredReplicas: 1,
      enabled: true,
      namespace: 'nocobase',
      deploymentName: 'app-workers',
      serviceAccountName: 'nocobase-orchestrator',
      imagePullPolicy: 'IfNotPresent',
      k8sContainerName: 'worker',
      k8sEnv: jsonText([], []),
      k8sEnvFrom: jsonText(DEFAULT_K8S_ENV_FROM, []),
      k8sVolumeMounts: jsonText(DEFAULT_K8S_VOLUME_MOUNTS, []),
      k8sVolumes: jsonText(DEFAULT_K8S_VOLUMES, []),
      networkMode: '',
      dockerSecurityOpt: '',
      dockerCapAdd: jsonText([], []),
      dockerCapDrop: jsonText([], []),
      k8sSecurityContext: jsonText({}, {}),
      k8sPodSecurityContext: jsonText({}, {}),
    };
  }

  return {
    ...stack,
    workerMode: splitWorkerMode(getStackWorkerMode(stack)),
    envVars: jsonText(stack.envVars, {}),
    resourceLimits: jsonText(stack.resourceLimits, {}),
    k8sEnv: jsonText(stack.k8sEnv, []),
    k8sEnvFrom: jsonText(stack.k8sEnvFrom, []),
    k8sVolumeMounts: jsonText(stack.k8sVolumeMounts, []),
    k8sVolumes: jsonText(stack.k8sVolumes, []),
    // Empty textarea keeps the server default (no-new-privileges:true) intact.
    dockerSecurityOpt: stack.dockerSecurityOpt == null ? '' : jsonText(stack.dockerSecurityOpt, []),
    dockerCapAdd: jsonText(stack.dockerCapAdd, []),
    dockerCapDrop: jsonText(stack.dockerCapDrop, []),
    k8sSecurityContext: jsonText(stack.k8sSecurityContext, {}),
    k8sPodSecurityContext: jsonText(stack.k8sPodSecurityContext, {}),
  };
}

function formValuesToStack(values: any) {
  const workerMode = normalizeWorkerMode(values.workerMode);
  if (!workerMode) {
    throw new Error('Select at least one process or queue');
  }
  if (workerMode.split(',').includes('!')) {
    throw new Error('Container worker stacks cannot include app process "!"');
  }

  return {
    ...values,
    workerMode,
    envVars: parseJsonText(values.envVars, {}, 'Environment variables'),
    resourceLimits: parseJsonText(values.resourceLimits, {}, 'Resource limits'),
    k8sEnv: parseJsonText(values.k8sEnv, [], 'Kubernetes env'),
    k8sEnvFrom: parseJsonText(values.k8sEnvFrom, [], 'Kubernetes envFrom'),
    k8sVolumeMounts: parseJsonText(values.k8sVolumeMounts, [], 'Kubernetes volume mounts'),
    k8sVolumes: parseJsonText(values.k8sVolumes, [], 'Kubernetes volumes'),
    // null (not [] or undefined) when blank: null survives JSON serialization and
    // clears a stored override on update, so the adapter's hardening default applies.
    dockerSecurityOpt: parseJsonText(values.dockerSecurityOpt, null, 'Docker security options'),
    dockerCapAdd: parseJsonText(values.dockerCapAdd, [], 'Docker capabilities add'),
    dockerCapDrop: parseJsonText(values.dockerCapDrop, [], 'Docker capabilities drop'),
    k8sSecurityContext: parseJsonText(values.k8sSecurityContext, {}, 'Kubernetes security context'),
    k8sPodSecurityContext: parseJsonText(values.k8sPodSecurityContext, {}, 'Kubernetes pod security context'),
    desiredReplicas: Number(values.desiredReplicas || 0),
    replicas: Number(values.replicas || 0),
  };
}

export function ContainerOrchestrator() {
  const t = useT();
  const api = useApp().apiClient;
  const [loading, setLoading] = useState(false);
  const [stacks, setStacks] = useState<StackInfo[]>([]);
  const [containers, setContainers] = useState<Record<number, ContainerInfo[]>>({});
  const [containerMeta, setContainerMeta] = useState<Record<number, any>>({});
  const [scaleValues, setScaleValues] = useState<Record<number, number>>({});
  const [logModal, setLogModal] = useState<{ visible: boolean; containerId: string; logs: string[] }>({
    visible: false,
    containerId: '',
    logs: [],
  });
  const [pkgLogModal, setPkgLogModal] = useState<{ visible: boolean; containerName: string; logs: string }>({
    visible: false,
    containerName: '',
    logs: '',
  });
  const [pingResult, setPingResult] = useState<PingResult | null>(null);
  const [settingsValues, setSettingsValues] = useState<OrchestratorSettingsValues>({
    adapterType: 'none',
    k8sNamespace: 'nocobase',
    workerLabelSelector: 'role=worker',
  });
  const [settingsModal, setSettingsModal] = useState(false);
  const [stackModal, setStackModal] = useState<{ visible: boolean; stack?: StackInfo | null }>({
    visible: false,
    stack: null,
  });
  const [settingsForm] = Form.useForm<OrchestratorSettingsValues>();
  const [stackForm] = Form.useForm();
  const [dockerNetworks, setDockerNetworks] = useState<{ id: string; name: string }[]>([]);
  const [queueOptions, setQueueOptions] = useState<DiscoveredQueue[]>([]);
  const [queuesLoading, setQueuesLoading] = useState(false);

  const fetchQueues = useCallback(async () => {
    setQueuesLoading(true);
    try {
      const res = await api.request({ url: '/workerQueueMappings:scanQueues', skipNotify: true });
      const data = res.data?.data || res.data;
      setQueueOptions(Array.isArray(data?.discovered) ? data.discovered : []);
    } catch {
      setQueueOptions([]);
    } finally {
      setQueuesLoading(false);
    }
  }, [api]);

  // Fetch Docker networks
  const fetchNetworks = useCallback(async () => {
    try {
      const res = await api.request({ url: '/workerOrchestrator:networks', skipNotify: true });
      let networks = res.data?.data || res.data;
      if (!Array.isArray(networks)) networks = [];
      setDockerNetworks(networks);
    } catch {
      setDockerNetworks([]);
    }
  }, [api]);

  // Ping the orchestrator adapter (only invoked when an adapter is configured)
  const fetchPing = useCallback(async () => {
    try {
      const res = await api.request({ url: '/workerOrchestrator:ping', skipNotify: true });
      setPingResult(res.data?.data || res.data);
    } catch {
      setPingResult({ connected: false, adapter: 'unknown' });
    }
  }, [api]);

  // Load stacks from DB
  const fetchStacks = useCallback(async () => {
    try {
      const res = await api.request({ url: '/orchestratorStacks:list', params: { pageSize: 50 }, skipNotify: true });
      const data = res.data?.data || [];
      setStacks(data);
      // Init scale values
      const sv: Record<number, number> = {};
      data.forEach((s: StackInfo) => {
        sv[s.id] = s.desiredReplicas;
      });
      setScaleValues(sv);
    } catch {
      // Collection might not exist yet
    }
  }, [api]);

  // Load containers for a specific stack
  const fetchContainers = useCallback(
    async (stackId: number) => {
      try {
        const res = await api.request({
          url: '/workerOrchestrator:containers',
          params: { stackId },
        });
        const data = res.data?.data || res.data;
        setContainers((prev) => ({ ...prev, [stackId]: data.data || [] }));
        setContainerMeta((prev) => ({ ...prev, [stackId]: data.meta || {} }));
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        message.error(t('Failed to load containers: {error}').replace('{error}', errMsg));
      }
    },
    [api, t],
  );

  // Load settings first; skip redundant adapter connection check when config is not set up
  const refreshOrchestrator = useCallback(async () => {
    let adapterType = 'none';
    try {
      const res = await api.request({ url: '/workerOrchestrator:getSettings', skipNotify: true });
      const data = (res.data?.data || res.data) as OrchestratorSettingsValues | undefined;
      if (data && typeof data === 'object') {
        adapterType = data.adapterType || 'none';
        setSettingsValues((prev) => ({ ...prev, ...data }));
      }
    } catch {
      // Settings not yet available — leave at defaults
    }

    if (!isAdapterConfigured(adapterType)) {
      setPingResult({ connected: false, adapter: 'none' });
      return;
    }

    await fetchPing();
    await fetchStacks();
  }, [api, fetchPing, fetchStacks]);

  useEffect(() => {
    if (settingsModal) {
      settingsForm.setFieldsValue(settingsValues);
    }
  }, [settingsModal, settingsValues, settingsForm]);

  // Save settings
  const handleSaveSettings = async (values: OrchestratorSettingsValues) => {
    setLoading(true);
    try {
      await api.request({
        url: '/workerOrchestrator:saveSettings',
        method: 'POST',
        data: values,
      });
      setSettingsValues((prev) => ({ ...prev, ...values }));
      setSettingsModal(false);
      if (!isAdapterConfigured(values.adapterType)) {
        message.success(t('Config saved'));
        setPingResult({ connected: false, adapter: 'none' });
      } else {
        message.success(t('Settings saved successfully. Reconnecting...'));
        await fetchPing();
        await fetchStacks();
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      message.error(t('Failed to save settings: {error}').replace('{error}', errMsg));
    } finally {
      setLoading(false);
    }
  };

  const openStackModal = (stack?: StackInfo) => {
    setStackModal({ visible: true, stack: stack || null });
    stackForm.setFieldsValue(stackToFormValues(stack));
    if (pingResult?.connected && pingResult.adapter === 'docker') {
      fetchNetworks();
    } else {
      setDockerNetworks([]);
    }
    fetchQueues();
  };

  const closeStackModal = () => {
    setStackModal({ visible: false, stack: null });
    stackForm.resetFields();
  };

  const handleSaveStack = async (values: Record<string, unknown>) => {
    setLoading(true);
    try {
      const payload = formValuesToStack(values);
      if (stackModal.stack?.id) {
        await api.request({
          url: '/orchestratorStacks:update',
          method: 'put',
          params: { filterByTk: stackModal.stack.id },
          data: payload,
        });
        message.success(t('Worker stack updated'));
      } else {
        await api.request({
          url: '/orchestratorStacks:create',
          method: 'post',
          data: payload,
        });
        message.success(t('Worker stack created'));
      }
      closeStackModal();
      await fetchStacks();
    } catch (err: any) {
      message.error(
        err?.response?.data?.errors?.[0]?.message || (err?.message ? t(err.message) : t('Failed to save worker stack')),
      );
    } finally {
      setLoading(false);
    }
  };

  // Initial load
  useEffect(() => {
    refreshOrchestrator();
    fetchQueues();
  }, [refreshOrchestrator, fetchQueues]);

  // Load containers for each stack and poll every 10s when orchestrator is connected.
  // Keyed on the stack IDs (not the stacks array, which gets a new identity on
  // every poll) so the interval is not torn down and re-fired each cycle.
  const stacksRef = useRef(stacks);
  stacksRef.current = stacks;
  const stackIds = stacks.map((s) => s.id).join(',');

  useEffect(() => {
    if (!pingResult?.connected) {
      return;
    }
    const doFetch = () => {
      stacksRef.current.forEach((s) => fetchContainers(s.id));
    };
    doFetch();

    const interval = setInterval(() => {
      fetchStacks(); // refresh stack info
      doFetch(); // refresh containers
    }, 10000);

    return () => clearInterval(interval);
  }, [pingResult?.connected, stackIds, fetchContainers, fetchStacks]);

  // Scale action
  const handleScale = async (stackId: number) => {
    const replicas = scaleValues[stackId];
    if (replicas === undefined) return;
    setLoading(true);
    try {
      const res = await api.request({
        url: '/workerOrchestrator:scale',
        method: 'POST',
        data: { stackId, replicas },
      });
      const result = res.data?.data || res.data;
      message.success(
        t('Scaled: {from} → {to} replicas')
          .replace('{from}', String(result.previousReplicas))
          .replace('{to}', String(result.currentReplicas)),
      );
      await fetchContainers(stackId);
      await fetchStacks();
    } catch (err: any) {
      message.error(err.response?.data?.errors?.[0]?.message || err.message);
    } finally {
      setLoading(false);
    }
  };

  // Start/Stop/Remove actions
  const handleAction = async (action: string, containerId: string, stackId: number) => {
    setLoading(true);
    try {
      await api.request({
        url: `/workerOrchestrator:${action}`,
        method: 'POST',
        data: { stackId, containerId },
      });
      const actionLabels: Record<string, string> = { stop: t('Stop'), start: t('Start'), remove: t('Remove') };
      message.success(
        t('{action} {container} successful')
          .replace('{action}', actionLabels[action] || action)
          .replace('{container}', containerId),
      );
      await fetchContainers(stackId);
    } catch (err: any) {
      message.error(err.response?.data?.errors?.[0]?.message || err.message);
    } finally {
      setLoading(false);
    }
  };

  // View logs
  const handleViewLogs = async (containerId: string, stackId: number) => {
    try {
      const res = await api.request({
        url: '/workerOrchestrator:logs',
        params: { stackId, containerId, tail: 200 },
      });
      const data = res.data?.data || res.data;
      setLogModal({ visible: true, containerId, logs: data.lines || [] });
    } catch (err: any) {
      message.error(t('Failed to get logs: {error}').replace('{error}', err.message));
    }
  };

  // Container table columns
  const containerColumns = [
    {
      title: t('Container'),
      dataIndex: 'name',
      key: 'name',
      render: (name: string, record: ContainerInfo) => (
        <Space>
          <Text code style={{ fontSize: 11 }}>
            {record.id}
          </Text>
          <Text>{name}</Text>
        </Space>
      ),
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: string) => <Tag color={STATUS_COLORS[status] || 'default'}>{status.toUpperCase()}</Tag>,
    },
    {
      title: t('Packages'),
      key: 'packages',
      width: 140,
      render: (_: any, record: any) => {
        const pStatus = record.packageStatus;
        if (!pStatus) return <Text type="secondary">-</Text>;
        let color = 'processing';
        if (pStatus.initStatus === 'succeeded') color = 'success';
        if (pStatus.initStatus === 'failed') color = 'error';
        const openLogs = () =>
          setPkgLogModal({ visible: true, containerName: record.name, logs: pStatus.lastInitLog || '' });
        return (
          <Tooltip title={pStatus.initProgressLog || t('Click to view logs')}>
            <Tag
              color={color}
              style={{ cursor: 'pointer' }}
              role="button"
              tabIndex={0}
              onClick={openLogs}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openLogs();
                }
              }}
            >
              {pStatus.initStatus === 'running' && <ReloadOutlined spin style={{ marginRight: 4 }} />}
              {pStatus.initStatus === 'succeeded'
                ? t('Installed')
                : pStatus.initStatus === 'failed'
                  ? t('Failed')
                  : `${pStatus.initProgressPercent || 0}%`}
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: t('Image'),
      dataIndex: 'image',
      key: 'image',
      ellipsis: true,
      render: (img: string) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {img}
        </Text>
      ),
    },
    {
      title: t('Age'),
      dataIndex: 'createdAt',
      key: 'age',
      width: 80,
      render: (dt: string) => (dt ? formatAge(dt) : '-'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 160,
      render: (_: any, record: ContainerInfo & { _stackId?: number }) => {
        const isK8s = pingResult?.adapter === 'kubernetes';
        const stackId = record._stackId;
        if (!stackId) return null;
        return (
          <Space size="small">
            {!isK8s &&
              (record.status === 'running' ? (
                <Tooltip title={t('Stop')}>
                  <Button
                    size="small"
                    type="text"
                    icon={<PauseCircleOutlined />}
                    onClick={() => handleAction('stop', record.id, stackId)}
                  />
                </Tooltip>
              ) : (
                <Tooltip title={t('Start')}>
                  <Button
                    size="small"
                    type="text"
                    icon={<PlayCircleOutlined style={{ color: '#52c41a' }} />}
                    onClick={() => handleAction('start', record.id, stackId)}
                  />
                </Tooltip>
              ))}
            <Tooltip title={t('Logs')}>
              <Button
                size="small"
                type="text"
                icon={<FileTextOutlined />}
                onClick={() => handleViewLogs(record.id, stackId)}
              />
            </Tooltip>
            <Popconfirm
              title={t('Remove this container?')}
              onConfirm={() => handleAction('remove', record.id, stackId)}
            >
              <Tooltip title={t('Remove')}>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} />
              </Tooltip>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const savedModes = splitWorkerMode(getStackWorkerMode(stackModal.stack));
  const savedSandboxModes = WORKER_PROCESS_DEFINITIONS.filter((mode) => mode.sandbox && savedModes.includes(mode.name));
  const discoveredModes = queueOptions.filter(
    (queue) => !getWorkerProcessDefinition(queue.workerProcessName || queue.name)?.sandbox,
  );
  const workerModeSelectOptions = Array.from(
    new Map(
      [ALL_WORKER_MODE, ...COMMON_WORKER_MODES, ...savedSandboxModes, ...discoveredModes].map((queue) => {
        const workerProcessName =
          'workerProcessName' in queue && typeof queue.workerProcessName === 'string'
            ? queue.workerProcessName
            : undefined;
        const processName = workerProcessName || resolveWorkerProcessName(queue.name);
        return [
          processName,
          {
            value: processName,
            label: `${t(queue.label)} (${processName})`,
            title:
              queue.name === processName
                ? t(queue.description)
                : `${t(queue.description)} - ${t('alias')}: ${queue.name}`,
          },
        ];
      }),
    ).values(),
  );
  const legacyOptions = workerModeSelectOptions.filter((option) => getWorkerProcessDefinition(option.value)?.sandbox);

  if (!pingResult) {
    return (
      <Spin
        tip={t('Connecting to orchestrator...')}
        style={{ display: 'flex', justifyContent: 'center', padding: 48 }}
      />
    );
  }

  return (
    <div>
      {/* Header */}
      <Card size="small" style={{ marginBottom: 16 }}>
        <Row justify="space-between" align="middle">
          <Col>
            <Space>
              <ApiOutlined style={{ fontSize: 18 }} />
              <Text strong>{t('Adapter')}: </Text>
              <Tag color="blue">{pingResult.adapter?.toUpperCase() || t('NONE')}</Tag>
              <Badge
                status={pingResult.connected ? 'success' : 'error'}
                text={pingResult.connected ? t('Connected') : t('Disconnected')}
              />
              {pingResult.leader !== undefined && (
                <>
                  <Text type="secondary">|</Text>
                  <Badge
                    status={pingResult.leader ? 'success' : 'default'}
                    text={pingResult.leader ? t('Leader (this node)') : t('Follower')}
                  />
                </>
              )}
            </Space>
          </Col>
          <Col>
            <Space>
              <Button type="primary" icon={<PlusOutlined />} onClick={() => openStackModal()}>
                {t('New worker stack')}
              </Button>
              <Button icon={<SettingOutlined />} onClick={() => setSettingsModal(true)}>
                {t('Settings')}
              </Button>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => {
                  refreshOrchestrator();
                }}
              >
                {t('Refresh')}
              </Button>
            </Space>
          </Col>
        </Row>
      </Card>

      {!pingResult.connected ? (
        <Alert
          type="warning"
          showIcon
          message={t('Orchestrator Not Connected')}
          description={t('Please configure the adapter settings and ensure the container runtime is accessible.')}
          style={{ marginBottom: 16 }}
          action={
            <Button size="small" type="primary" onClick={() => setSettingsModal(true)}>
              {t('Configure Settings')}
            </Button>
          }
        />
      ) : (
        <>
          {/* Stacks */}
          {stacks.length === 0 && (
            <Alert
              type="info"
              showIcon
              message={t('No stacks configured')}
              description={t('Create a worker stack here, then scale it to start worker pods.')}
              style={{ marginBottom: 16 }}
            />
          )}

          {stacks.map((stack) => {
            const stackContainers = (containers[stack.id] || []).map((c) => ({ ...c, _stackId: stack.id }));
            const meta = containerMeta[stack.id] || {};
            const workerMode = getStackWorkerMode(stack);

            return (
              <Card
                key={stack.id}
                title={
                  <Space>
                    <CloudServerOutlined />
                    <span>{stack.name}</span>
                    <Tag>{stack.adapter}</Tag>
                    <Tooltip title={workerMode}>
                      <Tag color={workerMode === '*' ? 'orange' : 'geekblue'}>{shortWorkerMode(workerMode)}</Tag>
                    </Tooltip>
                  </Space>
                }
                extra={
                  <Space>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {stack.image}
                    </Text>
                    <Tooltip title={t('Edit worker stack')}>
                      <Button
                        aria-label={t('Edit worker stack')}
                        size="small"
                        type="text"
                        icon={<EditOutlined />}
                        onClick={() => openStackModal(stack)}
                      />
                    </Tooltip>
                  </Space>
                }
                style={{ marginBottom: 16 }}
              >
                {/* Scale controls */}
                <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Text>{t('Replicas')}:</Text>
                  <Button
                    size="small"
                    icon={<ShrinkOutlined />}
                    disabled={loading || (scaleValues[stack.id] || 0) <= 0}
                    onClick={() =>
                      setScaleValues((prev) => ({ ...prev, [stack.id]: Math.max(0, (prev[stack.id] || 0) - 1) }))
                    }
                  />
                  <InputNumber
                    min={0}
                    max={20}
                    value={scaleValues[stack.id] ?? stack.desiredReplicas}
                    onChange={(v) => setScaleValues((prev) => ({ ...prev, [stack.id]: v ?? 0 }))}
                    style={{ width: 70 }}
                  />
                  <Button
                    size="small"
                    icon={<ExpandAltOutlined />}
                    disabled={loading || (scaleValues[stack.id] || 0) >= 20}
                    onClick={() =>
                      setScaleValues((prev) => ({ ...prev, [stack.id]: Math.min(20, (prev[stack.id] || 0) + 1) }))
                    }
                  />
                  <Button
                    type="primary"
                    loading={loading}
                    onClick={() => handleScale(stack.id)}
                    disabled={(scaleValues[stack.id] ?? stack.desiredReplicas) === meta.running}
                  >
                    {t('Scale')}
                  </Button>
                  <Text type="secondary">
                    {meta.running ?? '?'} / {scaleValues[stack.id] ?? stack.desiredReplicas} {t('running')}
                  </Text>
                  <Button size="small" icon={<ReloadOutlined />} onClick={() => fetchContainers(stack.id)} />
                </div>

                {/* Container list */}
                <Table
                  dataSource={stackContainers}
                  columns={containerColumns}
                  rowKey="id"
                  size="small"
                  pagination={false}
                  locale={{ emptyText: t('No containers') }}
                />
              </Card>
            );
          })}
        </>
      )}

      {/* Log viewer modal */}
      <Modal
        title={`${t('Logs')}: ${logModal.containerId}`}
        open={logModal.visible}
        onCancel={() => setLogModal({ visible: false, containerId: '', logs: [] })}
        footer={null}
        width={900}
      >
        <pre
          style={{
            maxHeight: 500,
            overflow: 'auto',
            background: '#1e1e1e',
            color: '#d4d4d4',
            padding: 12,
            borderRadius: 6,
            fontSize: 11,
            lineHeight: 1.6,
            fontFamily: 'Consolas, Monaco, monospace',
          }}
        >
          {logModal.logs.length > 0 ? logModal.logs.join('\n') : t('No logs available')}
        </pre>
      </Modal>

      {/* Package Log viewer modal */}
      <Modal
        title={`${t('Package Logs')}: ${pkgLogModal.containerName}`}
        open={pkgLogModal.visible}
        onCancel={() => setPkgLogModal({ visible: false, containerName: '', logs: '' })}
        footer={null}
        width={900}
      >
        <pre
          style={{
            maxHeight: 500,
            overflow: 'auto',
            background: '#1e1e1e',
            color: '#d4d4d4',
            padding: 12,
            borderRadius: 6,
            fontSize: 11,
            lineHeight: 1.6,
            fontFamily: 'Consolas, Monaco, monospace',
            whiteSpace: 'pre-wrap',
          }}
        >
          {pkgLogModal.logs || t('No logs available')}
        </pre>
      </Modal>

      {/* Worker Stack Modal */}
      <Modal
        title={stackModal.stack ? t('Edit worker stack') : t('New worker stack')}
        open={stackModal.visible}
        onCancel={closeStackModal}
        onOk={() => stackForm.submit()}
        okText={t('Save')}
        confirmLoading={loading}
        width={860}
        destroyOnClose
      >
        <Form form={stackForm} layout="vertical" onFinish={handleSaveStack}>
          {/* Row 1: Stack name | Image */}
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item
                name="name"
                label={t('Stack name')}
                rules={[
                  { required: true, message: t('Stack name is required') },
                  { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('Use a lowercase Kubernetes-safe name') },
                ]}
              >
                <Input placeholder="app-workers" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="image"
                label={t('Image')}
                extra={t(
                  'Leave empty to inherit the app image. Configure an explicit image in Worker template when Kubernetes requires one.',
                )}
              >
                <Input placeholder={t('Inherited from app')} />
              </Form.Item>
            </Col>
          </Row>

          {/* Row 2: Adapter | Desired replicas | Enabled */}
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="adapter" label={t('Adapter')} rules={[{ required: true }]}>
                <Select>
                  <Select.Option value="kubernetes">{t('Kubernetes')}</Select.Option>
                  <Select.Option value="docker">{t('Docker')}</Select.Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="desiredReplicas" label={t('Desired replicas')} rules={[{ required: true }]}>
                <InputNumber min={0} max={20} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="workerMode"
            label={t('Processes / queues')}
            extra={t(
              'Use tags for custom process keys. Skill Hub uses workflow:process and a separately configured AI Sandbox runner.',
            )}
            rules={[
              {
                validator: (_: unknown, value: string[] | string | undefined) =>
                  normalizeWorkerMode(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(t('Select at least one process or queue'))),
              },
            ]}
          >
            <Select
              mode="tags"
              loading={queuesLoading}
              options={
                legacyOptions.length
                  ? [
                      ...workerModeSelectOptions.filter((option) => !getWorkerProcessDefinition(option.value)?.sandbox),
                      { label: t('Compatibility'), options: legacyOptions },
                    ]
                  : workerModeSelectOptions
              }
              placeholder={DEFAULT_WORKER_MODE}
              tokenSeparators={[',']}
              showSearch
            />
          </Form.Item>

          <Form.Item noStyle shouldUpdate={(prev, curr) => prev.workerMode !== curr.workerMode}>
            {() => {
              const workerMode = normalizeWorkerMode(stackForm.getFieldValue('workerMode')) || '';
              if (!workerMode.includes('*')) {
                return null;
              }
              return (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message={t('WORKER_MODE=* makes this stack consume every queue. Prefer explicit queues in HA.')}
                />
              );
            }}
          </Form.Item>

          {/* Row 3: Deployment name | Service account | Image pull policy */}
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="deploymentName" label={t('Deployment name')}>
                <Input placeholder="app-workers" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="serviceAccountName" label={t('Service account')}>
                <Input placeholder="nocobase-orchestrator" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="imagePullPolicy" label={t('Image pull policy')}>
                <Select>
                  <Select.Option value="IfNotPresent">IfNotPresent</Select.Option>
                  <Select.Option value="Always">Always</Select.Option>
                  <Select.Option value="Never">Never</Select.Option>
                </Select>
              </Form.Item>
            </Col>
          </Row>

          {/* Row 4: Container name | Namespace | Network Mode */}
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="k8sContainerName" label={t('Container name')}>
                <Input placeholder="worker" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="namespace" label={t('Namespace')}>
                <Input placeholder="nocobase" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item noStyle shouldUpdate={(prev, curr) => prev.adapter !== curr.adapter}>
                {() => {
                  if (stackForm.getFieldValue('adapter') === 'docker') {
                    return (
                      <Form.Item
                        name="networkMode"
                        label={t('Docker Network')}
                        extra={t('Main network. Workers also inherit app networks.')}
                      >
                        <Select allowClear placeholder={t('Default (bridge)')}>
                          <Select.Option value="bridge">bridge</Select.Option>
                          <Select.Option value="host">host</Select.Option>
                          {(Array.isArray(dockerNetworks) ? dockerNetworks : []).map((n) => (
                            <Select.Option key={n.id} value={n.name}>
                              {n.name}
                            </Select.Option>
                          ))}
                        </Select>
                      </Form.Item>
                    );
                  }
                  return null;
                }}
              </Form.Item>
            </Col>
          </Row>

          <Form.Item noStyle shouldUpdate={(prev, curr) => prev.adapter !== curr.adapter}>
            {() => {
              if (stackForm.getFieldValue('adapter') !== 'docker') {
                return null;
              }
              return (
                <Row gutter={12}>
                  <Col span={8}>
                    <Form.Item
                      name="dockerSecurityOpt"
                      label={t('Docker security options JSON')}
                      extra={t('Leave empty to keep the default no-new-privileges:true.')}
                    >
                      <Input.TextArea rows={4} placeholder='["no-new-privileges:true"]' />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="dockerCapAdd" label={t('Docker capabilities to add JSON')}>
                      <Input.TextArea rows={4} placeholder='["SYS_ADMIN"]' />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="dockerCapDrop" label={t('Docker capabilities to drop JSON')}>
                      <Input.TextArea rows={4} placeholder='["ALL"]' />
                    </Form.Item>
                  </Col>
                </Row>
              );
            }}
          </Form.Item>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item
                name="envVars"
                label={t('Environment variables JSON')}
                extra={t('WORKER_MODE is managed by Processes / queues above.')}
              >
                <Input.TextArea rows={8} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="resourceLimits" label={t('Resource limits JSON')}>
                <Input.TextArea rows={8} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="k8sEnvFrom" label={t('Kubernetes envFrom JSON')}>
                <Input.TextArea rows={7} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="k8sEnv" label={t('Kubernetes env JSON')}>
                <Input.TextArea rows={7} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="k8sVolumeMounts" label={t('Kubernetes volumeMounts JSON')}>
                <Input.TextArea rows={7} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="k8sVolumes" label={t('Kubernetes volumes JSON')}>
                <Input.TextArea rows={7} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item noStyle shouldUpdate={(prev, curr) => prev.adapter !== curr.adapter}>
            {() => {
              if (stackForm.getFieldValue('adapter') !== 'kubernetes') {
                return null;
              }
              return (
                <Row gutter={12}>
                  <Col span={12}>
                    <Form.Item name="k8sSecurityContext" label={t('Kubernetes security context JSON')}>
                      <Input.TextArea rows={6} placeholder='{"allowPrivilegeEscalation": false}' />
                    </Form.Item>
                  </Col>
                  <Col span={12}>
                    <Form.Item name="k8sPodSecurityContext" label={t('Kubernetes pod security context JSON')}>
                      <Input.TextArea rows={6} placeholder='{"runAsNonRoot": true}' />
                    </Form.Item>
                  </Col>
                </Row>
              );
            }}
          </Form.Item>
        </Form>
      </Modal>

      {/* Settings Modal */}
      <Modal
        title={t('Orchestrator Settings')}
        open={settingsModal}
        onCancel={() => setSettingsModal(false)}
        footer={null}
        width={600}
      >
        <Form
          form={settingsForm}
          layout="vertical"
          onFinish={handleSaveSettings}
          initialValues={{ adapterType: 'none', k8sNamespace: 'nocobase', workerLabelSelector: 'role=worker' }}
        >
          <Form.Item name="adapterType" label={t('Adapter')} rules={[{ required: true }]}>
            <Select>
              <Select.Option value="none">{t('Disabled')}</Select.Option>
              <Select.Option value="docker">{t('Docker')}</Select.Option>
              <Select.Option value="kubernetes">{t('Kubernetes')}</Select.Option>
            </Select>
          </Form.Item>

          <Form.Item noStyle shouldUpdate={(prev, curr) => prev.adapterType !== curr.adapterType}>
            {() => {
              const adapter = settingsForm.getFieldValue('adapterType');
              if (adapter === 'docker') {
                return (
                  <Card size="small" title={t('Docker Configuration')} style={{ marginBottom: 16 }}>
                    <Form.Item name="dockerSocketPath" label={t('Socket Path')} extra="/var/run/docker.sock">
                      <Input />
                    </Form.Item>
                    <Form.Item
                      name="dockerHost"
                      label={t('TCP Host')}
                      extra={t('e.g. tcp://192.168.1.10:2376 (Overrides socket)')}
                    >
                      <Input />
                    </Form.Item>
                  </Card>
                );
              }
              if (adapter === 'kubernetes') {
                return (
                  <Card size="small" title={t('Kubernetes Configuration')} style={{ marginBottom: 16 }}>
                    <Form.Item name="k8sNamespace" label={t('Namespace')} extra="nocobase">
                      <Input />
                    </Form.Item>
                    <Form.Item
                      name="k8sKubeconfig"
                      label={t('Kubeconfig')}
                      extra={t(
                        'Paste kubeconfig YAML or enter a file path. Leave empty to use in-cluster ServiceAccount.',
                      )}
                    >
                      <Input.TextArea rows={4} />
                    </Form.Item>
                  </Card>
                );
              }
              return null;
            }}
          </Form.Item>

          <Form.Item
            name="workerLabelSelector"
            label={t('Worker Label Selector')}
            extra={t('Only containers with this label will be managed. Example: role=worker')}
          >
            <Input />
          </Form.Item>

          <Form.Item style={{ marginBottom: 0 }}>
            <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={loading} block>
              {t('Save Settings & Reconnect')}
            </Button>
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
