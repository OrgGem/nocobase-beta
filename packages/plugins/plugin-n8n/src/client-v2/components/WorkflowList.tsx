// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tree,
  Typography,
  Upload,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AppstoreOutlined,
  CopyOutlined,
  DeleteOutlined,
  DesktopOutlined,
  DiffOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FileTextOutlined,
  FolderOutlined,
  ImportOutlined,
  PartitionOutlined,
  PlusOutlined,
  ProjectOutlined,
  ReloadOutlined,
  SearchOutlined,
  SendOutlined,
  TagOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { WorkflowCanvas } from './WorkflowCanvas';
import { N8nEmbeddedPreview } from './N8nEmbeddedPreview';
import {
  buildN8nOpenDiffCommand,
  buildN8nOpenWorkflowCommand,
  extractWorkflowWebhooks,
  normalizeN8nPreviewDemoUrl,
} from '../../shared/embed-preview';
import { useApp } from '@nocobase/client-v2';
import { useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { getApiErrorMessage, unwrapListPayload } from './utils';

interface ProjectItem {
  id: string;
  name: string;
}

interface TagItem {
  id: string;
  name: string;
}

interface WorkflowNodeSummary {
  id?: string;
  name?: string;
  type?: string;
  parameters?: Record<string, unknown>;
}

export type WorkflowItem = {
  id: string;
  name: string;
  active: boolean;
  tags?: TagItem[];
  projectId?: string;
  projectName?: string;
  createdAt?: string;
  updatedAt?: string;
  connections?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  data?: {
    name?: string;
    nodes?: WorkflowNodeSummary[];
    connections?: Record<string, unknown>;
    activeVersion?: { nodes?: WorkflowNodeSummary[]; connections?: Record<string, unknown> };
  };
  nodes?: WorkflowNodeSummary[];
  activeVersion?: {
    nodes?: WorkflowNodeSummary[];
    connections?: Record<string, unknown>;
  };
};

interface ProvisionTestRunnerResult {
  workflowId: string;
  name: string;
  active: boolean;
  webhookPath: string;
  webhookUrl?: string | null;
}

interface WebhookInvokeResponse {
  ok: boolean;
  status: number;
  durationMs: number;
  contentType: string;
  body: unknown;
}

type TreeFilter = { type: 'all' } | { type: 'project'; id: string } | { type: 'tag'; id: string };
type StatusFilterKey = 'all' | 'active' | 'inactive';
type TriggerFilterKey = 'all' | 'webhook' | 'schedule' | 'manual';

function getWorkflowNodes(record: WorkflowItem): WorkflowNodeSummary[] {
  const rawData = record.data ?? record;
  return record.activeVersion?.nodes ?? record.nodes ?? rawData?.activeVersion?.nodes ?? rawData?.nodes ?? [];
}

function downloadWorkflowJson(workflow: WorkflowItem) {
  const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = (workflow.name || `workflow-${workflow.id}`).replace(/[^a-zA-Z0-9_-]+/g, '-');
  link.href = url;
  link.download = `${safeName}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export const WorkflowList: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const t = useT();
  const api = useApp().apiClient;
  const {
    instanceId,
    currentInstance,
    openExecutionsForWorkflow,
    refreshOverview,
    inspectWorkflowId,
    setInspectWorkflowId,
  } = useCurrentInstance();

  const hasEmbeddedPreview = Boolean(normalizeN8nPreviewDemoUrl(currentInstance?.previewUrl));
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('all');
  const [triggerFilter, setTriggerFilter] = useState<TriggerFilterKey>('all');
  const [treeFilter, setTreeFilter] = useState<TreeFilter>({ type: 'all' });

  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<WorkflowItem | null>(null);
  const [detailView, setDetailView] = useState<'embed' | 'canvas' | 'webhook' | 'diff' | 'json'>('embed');
  const [provisioningRunner, setProvisioningRunner] = useState(false);
  const [provisionedInfo, setProvisionedInfo] = useState<ProvisionTestRunnerResult | null>(null);

  // Import JSON + optional Visual Diff state
  const [importOpen, setImportOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importNameOverride, setImportNameOverride] = useState('');
  const [importTargetWfId, setImportTargetWfId] = useState<string | undefined>();
  const [importTargetWfRaw, setImportTargetWfRaw] = useState<WorkflowItem | null>(null);
  const [importActivate, setImportActivate] = useState(false);
  const [importTab, setImportTab] = useState<'json' | 'diff'>('json');
  const [importing, setImporting] = useState(false);

  // Tag management modal
  const [newTagName, setNewTagName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  const [tagModalWf, setTagModalWf] = useState<WorkflowItem | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [savingTags, setSavingTags] = useState(false);

  // Diff comparison state inside Workflow Drawer
  const [compareWfId, setCompareWfId] = useState<string | undefined>();
  const [compareWfRaw, setCompareWfRaw] = useState<WorkflowItem | null>(null);

  // Webhook Tester state inside Workflow Drawer
  const [webhookPath, setWebhookPath] = useState('');
  const [webhookMethod, setWebhookMethod] = useState('POST');
  const [webhookTestMode, setWebhookTestMode] = useState(false);
  const [webhookHeadersText, setWebhookHeadersText] = useState('{}');
  const [webhookPayloadText, setWebhookPayloadText] = useState('{\n  "source": "nocobase"\n}');
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookResult, setWebhookResult] = useState<WebhookInvokeResponse | null>(null);

  const {
    data: wfData,
    loading: wfLoading,
    refresh: refreshWf,
  } = useN8nRequest('n8nWorkflows', 'list', {}, { enabled: active });
  const { data: projectsData, loading: projLoading } = useN8nRequest('n8nProjects', 'list', {}, { enabled: active });
  const {
    data: tagsData,
    loading: tagsLoading,
    refresh: refreshTags,
  } = useN8nRequest('n8nTags', 'list', {}, { enabled: active });

  const workflows: WorkflowItem[] = useMemo(() => unwrapListPayload<WorkflowItem>(wfData), [wfData]);
  const projects: ProjectItem[] = useMemo(() => unwrapListPayload<ProjectItem>(projectsData), [projectsData]);
  const tags: TagItem[] = useMemo(() => unwrapListPayload<TagItem>(tagsData), [tagsData]);

  const projectMap = useMemo(() => {
    const map = new Map<string, string>();
    projects.forEach((p) => map.set(p.id, p.name));
    return map;
  }, [projects]);

  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    workflows.forEach((w) => {
      const pid = w.projectId || '_unassigned';
      counts.set(pid, (counts.get(pid) || 0) + 1);
    });
    return counts;
  }, [workflows]);

  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    workflows.forEach((w) => {
      w.tags?.forEach((tag) => {
        counts.set(tag.id || tag.name, (counts.get(tag.id || tag.name) || 0) + 1);
      });
    });
    return counts;
  }, [workflows]);

  const filteredWorkflows = useMemo(() => {
    let filtered = workflows;

    if (treeFilter.type === 'project') {
      filtered = filtered.filter((w) => w.projectId === treeFilter.id);
    } else if (treeFilter.type === 'tag') {
      filtered = filtered.filter((w) => w.tags?.some((tag) => (tag.id || tag.name) === treeFilter.id));
    }

    if (statusFilter === 'active') {
      filtered = filtered.filter((w) => w.active);
    } else if (statusFilter === 'inactive') {
      filtered = filtered.filter((w) => !w.active);
    }

    if (triggerFilter !== 'all') {
      filtered = filtered.filter((w) => {
        const nodes = getWorkflowNodes(w);
        return nodes.some((n) => {
          const typeLower = (n.type || '').toLowerCase();
          if (triggerFilter === 'webhook') return typeLower.includes('webhook');
          if (triggerFilter === 'schedule') return typeLower.includes('schedule') || typeLower.includes('cron');
          return typeLower.includes('manualtrigger');
        });
      });
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      filtered = filtered.filter(
        (w) =>
          w.name?.toLowerCase().includes(q) ||
          w.tags?.some((tag) => tag.name?.toLowerCase().includes(q)) ||
          projectMap
            .get(w.projectId || '')
            ?.toLowerCase()
            .includes(q),
      );
    }

    return filtered;
  }, [workflows, treeFilter, statusFilter, triggerFilter, search, projectMap]);

  const treeData = useMemo(() => {
    const projectChildren = projects.map((p) => ({
      key: `project:${p.id}`,
      title: (
        <span style={{ whiteSpace: 'normal', wordWrap: 'break-word', display: 'flex', alignItems: 'center', gap: 6 }}>
          {p.name}{' '}
          <Badge
            count={projectCounts.get(p.id) || 0}
            size="small"
            style={{ backgroundColor: '#1890ff', marginLeft: 'auto' }}
          />
        </span>
      ),
      icon: <FolderOutlined />,
    }));

    const unassignedCount = projectCounts.get('_unassigned') || 0;
    if (unassignedCount > 0) {
      projectChildren.push({
        key: 'project:_unassigned',
        title: (
          <span>
            {t('Unassigned')} <Badge count={unassignedCount} size="small" style={{ backgroundColor: '#999' }} />
          </span>
        ),
        icon: <FolderOutlined />,
      });
    }

    const tagChildren = tags.map((tag) => ({
      key: `tag:${tag.id || tag.name}`,
      title: (
        <span style={{ whiteSpace: 'normal', wordWrap: 'break-word', display: 'flex', alignItems: 'center', gap: 6 }}>
          {tag.name}{' '}
          <Badge
            count={tagCounts.get(tag.id || tag.name) || 0}
            size="small"
            style={{ backgroundColor: '#52c41a', marginLeft: 'auto' }}
          />
        </span>
      ),
      icon: <TagOutlined />,
    }));

    return [
      {
        key: 'all',
        title: (
          <span>
            {t('All Workflows')} <Badge count={workflows.length} size="small" style={{ backgroundColor: '#722ed1' }} />
          </span>
        ),
        icon: <AppstoreOutlined />,
      },
      {
        key: 'projects',
        title: t('Projects'),
        icon: <ProjectOutlined />,
        children: projectChildren.length > 0 ? projectChildren : undefined,
        selectable: false,
      },
      {
        key: 'tags',
        title: t('Tags'),
        icon: <TagOutlined />,
        children: tagChildren.length > 0 ? tagChildren : undefined,
        selectable: false,
      },
    ];
  }, [projects, tags, workflows.length, projectCounts, tagCounts, t]);

  const handleTreeSelect = (selectedKeys: React.Key[]) => {
    const key = selectedKeys[0] as string;
    if (!key || key === 'all') {
      setTreeFilter({ type: 'all' });
    } else if (key.startsWith('project:')) {
      setTreeFilter({ type: 'project', id: key.replace('project:', '') });
    } else if (key.startsWith('tag:')) {
      setTreeFilter({ type: 'tag', id: key.replace('tag:', '') });
    }
  };

  const handleToggleActive = async (id: string, active: boolean) => {
    try {
      const action = active ? 'activate' : 'deactivate';
      await api.request({ url: `n8nWorkflows:${action}`, method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t(active ? 'Activated' : 'Deactivated'));
      await refreshWf({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleViewDetail = async (id: string) => {
    try {
      const res = await api.request({ url: 'n8nWorkflows:get', params: { instanceId, filterByTk: id } });
      const payload = (res?.data?.data ?? res?.data) as WorkflowItem | null;
      setDetail(payload);
      setWebhookResult(null);
      setCompareWfId(undefined);
      setCompareWfRaw(null);

      const hooks = payload ? extractWorkflowWebhooks(payload) : [];
      if (hooks.length > 0) {
        setWebhookPath(hooks[0].path);
        setWebhookMethod(hooks[0].httpMethod);
      } else {
        setWebhookPath('');
        setWebhookMethod('POST');
      }

      setDetailView(hasEmbeddedPreview ? 'embed' : 'canvas');
      setDetailOpen(true);
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  useEffect(() => {
    if (inspectWorkflowId && instanceId) {
      const targetId = inspectWorkflowId;
      setInspectWorkflowId(null);
      handleViewDetail(targetId);
    }
  }, [inspectWorkflowId, instanceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleExportWorkflow = async (id: string) => {
    try {
      const res = await api.request({ url: 'n8nWorkflows:get', params: { instanceId, filterByTk: id } });
      const payload = (res?.data?.data ?? res?.data) as WorkflowItem | null;
      if (payload) {
        downloadWorkflowJson(payload);
      }
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleCloneWorkflow = async (id: string) => {
    try {
      await api.request({ url: 'n8nWorkflows:clone', method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t('Cloned workflow'));
      await refreshWf({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleDeleteWorkflow = async (id: string) => {
    try {
      await api.request({ url: 'n8nWorkflows:destroy', method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t('Deleted'));
      await refreshWf({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleProvisionTestRunner = async () => {
    setProvisioningRunner(true);
    try {
      const res = await api.request({
        url: 'n8nWorkflows:provisionTestRunner',
        method: 'post',
        params: { instanceId },
      });
      const info = (res?.data?.data ?? res?.data) as ProvisionTestRunnerResult;
      await refreshWf({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
      setProvisionedInfo(info);
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setProvisioningRunner(false);
    }
  };

  const handleSelectImportTarget = async (targetId?: string) => {
    setImportTargetWfId(targetId);
    if (!targetId) {
      setImportTargetWfRaw(null);
      return;
    }
    try {
      const res = await api.request({ url: 'n8nWorkflows:get', params: { instanceId, filterByTk: targetId } });
      setImportTargetWfRaw((res?.data?.data ?? res?.data) as WorkflowItem | null);
    } catch {
      setImportTargetWfRaw(null);
    }
  };

  const parsedImportWorkflow = useMemo(() => {
    if (!importJsonText.trim()) return null;
    try {
      return JSON.parse(importJsonText) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [importJsonText]);

  const importDiffCommand = useMemo(() => {
    if (!parsedImportWorkflow) return null;
    return buildN8nOpenDiffCommand(importTargetWfRaw, parsedImportWorkflow, false);
  }, [importTargetWfRaw, parsedImportWorkflow]);

  const handleImportSubmit = async () => {
    if (!parsedImportWorkflow) {
      message.error(t('Please enter valid workflow JSON'));
      return;
    }
    setImporting(true);
    try {
      await api.request({
        url: 'n8nWorkflows:importJson',
        method: 'post',
        params: { instanceId },
        data: {
          workflow: parsedImportWorkflow,
          ...(importTargetWfId ? { targetWorkflowId: importTargetWfId } : {}),
          ...(importNameOverride.trim() ? { name: importNameOverride.trim() } : {}),
          activate: importActivate,
        },
      });
      message.success(importTargetWfId ? t('Updated workflow from JSON') : t('Imported new workflow'));
      setImportOpen(false);
      setImportJsonText('');
      setImportNameOverride('');
      setImportTargetWfId(undefined);
      setImportTargetWfRaw(null);
      setImportActivate(false);
      await refreshWf({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setImporting(false);
    }
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;
    setCreatingTag(true);
    try {
      await api.request({
        url: 'n8nTags:create',
        method: 'post',
        params: { instanceId },
        data: { name: newTagName.trim() },
      });
      setNewTagName('');
      message.success(t('Created tag'));
      await refreshTags({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setCreatingTag(false);
    }
  };

  const handleSaveWorkflowTags = async () => {
    if (!tagModalWf) return;
    setSavingTags(true);
    try {
      await api.request({
        url: 'n8nWorkflows:updateTags',
        method: 'post',
        params: { instanceId, filterByTk: tagModalWf.id },
        data: { tagIds: selectedTagIds },
      });
      message.success(t('Saved'));
      setTagModalWf(null);
      await refreshWf({ force: true, resetErrorBudget: true });
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setSavingTags(false);
    }
  };

  const handleSelectCompareWorkflow = async (wfId?: string) => {
    setCompareWfId(wfId);
    if (!wfId) {
      setCompareWfRaw(null);
      return;
    }
    try {
      const res = await api.request({ url: 'n8nWorkflows:get', params: { instanceId, filterByTk: wfId } });
      setCompareWfRaw((res?.data?.data ?? res?.data) as WorkflowItem | null);
    } catch {
      setCompareWfRaw(null);
    }
  };

  const handleInvokeWebhook = async () => {
    if (!webhookPath.trim()) {
      message.error(t('Webhook path is required'));
      return;
    }
    let parsedHeaders: Record<string, string> = {};
    let parsedPayload: unknown;
    try {
      parsedHeaders = webhookHeadersText.trim() ? (JSON.parse(webhookHeadersText) as Record<string, string>) : {};
    } catch {
      message.error(t('Headers must be valid JSON'));
      return;
    }
    if (webhookMethod !== 'GET' && webhookPayloadText.trim()) {
      try {
        parsedPayload = JSON.parse(webhookPayloadText);
      } catch {
        parsedPayload = webhookPayloadText;
      }
    }

    setWebhookBusy(true);
    try {
      const res = await api.request({
        url: 'n8nWorkflows:triggerWebhook',
        method: 'post',
        params: { instanceId },
        data: {
          path: webhookPath.trim(),
          method: webhookMethod,
          headers: parsedHeaders,
          payload: parsedPayload,
          testMode: webhookTestMode,
        },
      });
      const out = (res?.data?.data ?? res?.data) as WebhookInvokeResponse;
      setWebhookResult(out);
      message.success(`${t('Webhook returned HTTP')} ${out.status}`);
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setWebhookBusy(false);
    }
  };

  const selectedTreeKey = useMemo(() => {
    if (treeFilter.type === 'all') return ['all'];
    if (treeFilter.type === 'project') return [`project:${treeFilter.id}`];
    if (treeFilter.type === 'tag') return [`tag:${treeFilter.id}`];
    return ['all'];
  }, [treeFilter]);

  const embedCommand = useMemo(() => (detail ? buildN8nOpenWorkflowCommand(detail) : null), [detail]);
  const detailDiffCommand = useMemo(() => {
    if (!detail) return null;
    return buildN8nOpenDiffCommand(compareWfRaw ?? null, detail, false);
  }, [compareWfRaw, detail]);
  const detectedWebhooks = useMemo(() => (detail ? extractWorkflowWebhooks(detail) : []), [detail]);
  const externalWorkflowUrl = useMemo(() => {
    if (!detail?.id || !currentInstance?.baseUrl) return null;
    return `${currentInstance.baseUrl.replace(/\/+$/, '')}/workflow/${encodeURIComponent(String(detail.id))}`;
  }, [currentInstance?.baseUrl, detail?.id]);

  const effectiveDetailView =
    (detailView === 'embed' || detailView === 'diff') && !hasEmbeddedPreview ? 'canvas' : detailView;

  const columns: ColumnsType<WorkflowItem> = [
    {
      title: t('Name'),
      dataIndex: 'name',
      key: 'name',
      render: (name: string, record: WorkflowItem) => (
        <div style={{ whiteSpace: 'normal', wordWrap: 'break-word', minWidth: 160 }}>
          <Typography.Link strong onClick={() => handleViewDetail(record.id)}>
            {name}
          </Typography.Link>
          {record.projectId && projectMap.has(record.projectId) ? (
            <Tag color="purple" style={{ marginLeft: 8, fontSize: 11, borderRadius: 12 }}>
              {projectMap.get(record.projectId)}
            </Tag>
          ) : null}
        </div>
      ),
    },
    {
      title: t('Active'),
      dataIndex: 'active',
      key: 'active',
      width: 75,
      render: (active: boolean, record: WorkflowItem) => (
        <Switch checked={active} onChange={(checked) => handleToggleActive(record.id, checked)} size="small" />
      ),
    },
    {
      title: t('Tags'),
      dataIndex: 'tags',
      key: 'tags',
      width: 210,
      render: (wfTags: TagItem[] | undefined, record: WorkflowItem) => (
        <Space size={[4, 4]} wrap>
          {wfTags?.map((tag) => (
            <Tag
              key={tag.id || tag.name}
              color="blue"
              style={{ cursor: 'pointer', borderRadius: 12 }}
              onClick={() => setTreeFilter({ type: 'tag', id: tag.id || tag.name })}
            >
              {tag.name}
            </Tag>
          ))}
          <Button
            type="text"
            size="small"
            aria-label={t('Manage Tags')}
            icon={<TagOutlined />}
            onClick={() => {
              setTagModalWf(record);
              setSelectedTagIds((record.tags || []).map((tg) => String(tg.id)));
            }}
          />
        </Space>
      ),
    },
    {
      title: t('Triggers / Types'),
      key: 'triggers',
      width: 220,
      render: (_val: unknown, record: WorkflowItem) => {
        const dNodes = getWorkflowNodes(record);
        if (!dNodes.length) return null;

        const triggerNodes = dNodes.filter(
          (n) => n.type?.toLowerCase().includes('trigger') || n.type?.toLowerCase().includes('webhook'),
        );

        return (
          <Space size={[4, 4]} wrap>
            {triggerNodes.map((n, idx) => {
              const nodeType = n.type || '';
              const shortTypeName = nodeType.replace(/^n8n-nodes-base\./, '').replace(/^@[^.]+\./, '');
              const isSchedule = nodeType.toLowerCase().includes('schedule');
              const color = isSchedule ? '#faad14' : '#fa541c';
              return (
                <Tag
                  key={n.id || `${shortTypeName}-${idx}`}
                  style={{ borderColor: color, color, borderRadius: 12, backgroundColor: 'transparent' }}
                >
                  <ThunderboltOutlined style={{ marginRight: 4 }} />
                  {shortTypeName}
                </Tag>
              );
            })}
          </Space>
        );
      },
    },
    {
      title: t('Updated'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 165,
      render: (v?: string) => (v ? new Date(v).toLocaleString() : ''),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 155,
      render: (_val: unknown, record: WorkflowItem) => (
        <Space size={2}>
          <Button
            type="link"
            size="small"
            aria-label={t('Workflow Detail')}
            icon={<EyeOutlined />}
            onClick={() => handleViewDetail(record.id)}
          />
          <Button
            type="link"
            size="small"
            aria-label={t('Export JSON')}
            icon={<DownloadOutlined />}
            onClick={() => handleExportWorkflow(record.id)}
          />
          <Button
            type="link"
            size="small"
            aria-label={t('Clone Workflow')}
            icon={<CopyOutlined />}
            onClick={() => handleCloneWorkflow(record.id)}
          />
          <Popconfirm title={t('Delete this workflow?')} onConfirm={() => handleDeleteWorkflow(record.id)}>
            <Button type="link" size="small" danger aria-label={t('Delete')} icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const loading = wfLoading || projLoading || tagsLoading;

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Sidebar Tree */}
      <div
        style={{
          width: 240,
          minWidth: 240,
          borderRight: '1px solid #f0f0f0',
          paddingRight: 16,
          overflow: 'auto',
        }}
      >
        <div style={{ marginBottom: 12, fontWeight: 600, fontSize: 14 }}>{t('Browse')}</div>
        {loading && !workflows.length ? (
          <Spin size="small" />
        ) : (
          <Tree
            treeData={treeData}
            selectedKeys={selectedTreeKey}
            onSelect={handleTreeSelect}
            defaultExpandAll
            showIcon
            blockNode
          />
        )}
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid #f0f0f0' }}>
          <Space.Compact size="small" style={{ width: '100%' }}>
            <Input
              aria-label={t('New tag name')}
              placeholder={t('New tag...')}
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              onPressEnter={handleCreateTag}
            />
            <Button
              aria-label={t('Create Tag')}
              icon={<PlusOutlined />}
              loading={creatingTag}
              onClick={handleCreateTag}
            />
          </Space.Compact>
        </div>
      </div>

      {/* Main Content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Space style={{ marginBottom: 14, width: '100%', justifyContent: 'space-between' }} align="center" wrap>
          <Space wrap>
            <Input.Search
              placeholder={t('Search workflows...')}
              onSearch={(v) => setSearch(v)}
              onChange={(e) => setSearch(e.target.value)}
              allowClear
              style={{ width: 240 }}
              prefix={<SearchOutlined />}
            />
            <Segmented
              size="small"
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as StatusFilterKey)}
              options={[
                { label: t('All'), value: 'all' },
                { label: t('Active'), value: 'active' },
                { label: t('Inactive'), value: 'inactive' },
              ]}
            />
            <Select
              size="small"
              value={triggerFilter}
              onChange={(v) => setTriggerFilter(v as TriggerFilterKey)}
              style={{ width: 130 }}
              options={[
                { label: t('All Triggers'), value: 'all' },
                { label: 'Webhook', value: 'webhook' },
                { label: 'Schedule', value: 'schedule' },
                { label: 'Manual', value: 'manual' },
              ]}
            />
            {treeFilter.type !== 'all' ? (
              <Tag
                closable
                onClose={() => setTreeFilter({ type: 'all' })}
                color={treeFilter.type === 'project' ? 'purple' : 'green'}
              >
                {treeFilter.type === 'project'
                  ? `${t('Project')}: ${
                      treeFilter.id === '_unassigned' ? t('Unassigned') : projectMap.get(treeFilter.id) || treeFilter.id
                    }`
                  : `${t('Tag')}: ${tags.find((tg) => (tg.id || tg.name) === treeFilter.id)?.name || treeFilter.id}`}
              </Tag>
            ) : null}
          </Space>
          <Space wrap>
            <Button icon={<ImportOutlined />} onClick={() => setImportOpen(true)}>
              {t('Import JSON')}
            </Button>
            <Button
              icon={<ExperimentOutlined />}
              loading={provisioningRunner}
              disabled={!instanceId}
              onClick={handleProvisionTestRunner}
            >
              {t('Provision Test Runner')}
            </Button>
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => refreshWf({ resetErrorBudget: true })}>
              {t('Refresh')}
            </Button>
          </Space>
        </Space>

        <Table
          columns={columns}
          dataSource={filteredWorkflows}
          rowKey="id"
          loading={loading}
          pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (total) => `${total} workflows` }}
          size="small"
        />
      </div>

      {/* Workflow Detail Drawer */}
      <Drawer
        title={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <Space wrap>
              <span>{detail?.name || detail?.data?.name || t('Workflow Detail')}</span>
              {detail?.id ? (
                <Button size="small" onClick={() => openExecutionsForWorkflow(String(detail.id))}>
                  {t('View Executions')}
                </Button>
              ) : null}
            </Space>
            <Space size={4} wrap style={{ marginRight: 24 }}>
              {hasEmbeddedPreview ? (
                <Button
                  type={effectiveDetailView === 'embed' ? 'primary' : 'default'}
                  size="small"
                  icon={<DesktopOutlined />}
                  onClick={() => setDetailView('embed')}
                >
                  {t('Embedded n8n')}
                </Button>
              ) : null}
              <Button
                type={effectiveDetailView === 'canvas' ? 'primary' : 'default'}
                size="small"
                icon={<PartitionOutlined />}
                onClick={() => setDetailView('canvas')}
              >
                {t('Flow')}
              </Button>
              <Button
                type={effectiveDetailView === 'webhook' ? 'primary' : 'default'}
                size="small"
                icon={<SendOutlined />}
                onClick={() => setDetailView('webhook')}
              >
                {t('Webhook Tester')}
              </Button>
              {hasEmbeddedPreview ? (
                <Button
                  type={effectiveDetailView === 'diff' ? 'primary' : 'default'}
                  size="small"
                  icon={<DiffOutlined />}
                  onClick={() => setDetailView('diff')}
                >
                  {t('Visual Diff')}
                </Button>
              ) : null}
              <Button
                type={effectiveDetailView === 'json' ? 'primary' : 'default'}
                size="small"
                icon={<FileTextOutlined />}
                onClick={() => setDetailView('json')}
              >
                JSON
              </Button>
            </Space>
          </div>
        }
        open={detailOpen}
        onClose={() => {
          setDetailOpen(false);
          setDetailView(hasEmbeddedPreview ? 'embed' : 'canvas');
        }}
        width="min(1160px, 94vw)"
        styles={{
          body: {
            padding: effectiveDetailView === 'embed' || effectiveDetailView === 'canvas' ? 0 : 20,
            height: 'calc(100vh - 55px)',
          },
        }}
      >
        {detail && effectiveDetailView === 'embed' ? (
          <N8nEmbeddedPreview
            previewUrl={currentInstance?.previewUrl}
            command={embedCommand}
            externalUrl={externalWorkflowUrl}
            height="calc(100vh - 105px)"
            title={detail.name || t('Workflow Detail')}
          />
        ) : null}

        {detail && effectiveDetailView === 'canvas' ? <WorkflowCanvas workflow={detail} /> : null}

        {detail && effectiveDetailView === 'webhook' ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {detectedWebhooks.length > 0 ? (
              <Alert
                type="info"
                showIcon
                message={t('Detected Webhook Triggers')}
                description={
                  <Space wrap style={{ marginTop: 4 }}>
                    {detectedWebhooks.map((wh) => (
                      <Tag
                        key={wh.nodeId}
                        color="blue"
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          setWebhookPath(wh.path);
                          setWebhookMethod(wh.httpMethod);
                        }}
                      >
                        {wh.httpMethod} /{wh.path} ({wh.nodeName})
                      </Tag>
                    ))}
                  </Space>
                }
              />
            ) : (
              <Alert type="warning" showIcon message={t('No Webhook trigger node detected; enter a path manually.')} />
            )}
            <Space wrap>
              <Select
                value={webhookMethod}
                onChange={setWebhookMethod}
                style={{ width: 100 }}
                options={['POST', 'GET', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ label: m, value: m }))}
              />
              <Input
                addonBefore={webhookTestMode ? '/webhook-test/' : '/webhook/'}
                value={webhookPath}
                onChange={(e) => setWebhookPath(e.target.value)}
                placeholder="nocobase-test-runner"
                style={{ width: 340 }}
              />
              <Space size={4}>
                <Switch size="small" checked={webhookTestMode} onChange={setWebhookTestMode} />
                <Typography.Text>{t('Test URL (/webhook-test)')}</Typography.Text>
              </Space>
              <Button type="primary" icon={<SendOutlined />} loading={webhookBusy} onClick={handleInvokeWebhook}>
                {t('Send Request')}
              </Button>
            </Space>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Card size="small" title={t('Request Headers (JSON)')}>
                <Input.TextArea
                  rows={8}
                  value={webhookHeadersText}
                  onChange={(e) => setWebhookHeadersText(e.target.value)}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />
              </Card>
              <Card size="small" title={t('Request Body (JSON)')}>
                <Input.TextArea
                  rows={8}
                  value={webhookPayloadText}
                  onChange={(e) => setWebhookPayloadText(e.target.value)}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />
              </Card>
            </div>
            {webhookResult ? (
              <Card
                size="small"
                title={
                  <Space>
                    <Tag color={webhookResult.ok ? 'success' : 'error'}>HTTP {webhookResult.status}</Tag>
                    <Typography.Text type="secondary">{webhookResult.durationMs}ms</Typography.Text>
                  </Space>
                }
                extra={
                  detail.id ? (
                    <Button size="small" type="link" onClick={() => openExecutionsForWorkflow(String(detail.id))}>
                      {t('Open Executions')}
                    </Button>
                  ) : null
                }
              >
                <pre style={{ margin: 0, maxHeight: 240, overflow: 'auto', fontSize: 12 }}>
                  {typeof webhookResult.body === 'string'
                    ? webhookResult.body
                    : JSON.stringify(webhookResult.body, null, 2)}
                </pre>
              </Card>
            ) : null}
          </Space>
        ) : null}

        {detail && effectiveDetailView === 'diff' ? (
          <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 105px)', gap: 12 }}>
            <Space wrap>
              <Typography.Text strong>{t('Compare against baseline workflow')}:</Typography.Text>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={t('Empty baseline (all nodes added)')}
                value={compareWfId}
                onChange={handleSelectCompareWorkflow}
                style={{ minWidth: 280 }}
                options={workflows
                  .filter((w) => String(w.id) !== String(detail.id))
                  .map((w) => ({ label: w.name, value: String(w.id) }))}
              />
            </Space>
            <div style={{ flex: 1, border: '1px solid #f0f0f0', borderRadius: 6, overflow: 'hidden' }}>
              <N8nEmbeddedPreview
                previewUrl={currentInstance?.previewUrl}
                mode="diff"
                command={detailDiffCommand}
                height="100%"
                title={`${detail.name} Diff`}
              />
            </div>
          </div>
        ) : null}

        {detail && effectiveDetailView === 'json' ? (
          <div>
            <Space style={{ marginBottom: 10 }}>
              <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadWorkflowJson(detail)}>
                {t('Download JSON')}
              </Button>
            </Space>
            <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 'calc(100vh - 150px)', margin: 0 }}>
              {JSON.stringify(detail, null, 2)}
            </pre>
          </div>
        ) : null}
      </Drawer>

      {/* Import JSON + Visual Diff Modal */}
      <Modal
        title={t('Import Workflow JSON')}
        open={importOpen}
        width="min(960px, 92vw)"
        onOk={handleImportSubmit}
        confirmLoading={importing}
        okText={importTargetWfId ? t('Update Workflow') : t('Create Workflow')}
        onCancel={() => setImportOpen(false)}
        destroyOnClose
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
            <Upload
              accept=".json,application/json"
              showUploadList={false}
              beforeUpload={(file) => {
                file
                  .text()
                  .then((txt) => setImportJsonText(txt))
                  .catch(() => undefined);
                return false;
              }}
            >
              <Button icon={<ImportOutlined />}>{t('Load .json File')}</Button>
            </Upload>
            {hasEmbeddedPreview ? (
              <Segmented
                value={importTab}
                onChange={(v) => setImportTab(v as 'json' | 'diff')}
                options={[
                  { label: t('JSON & Options'), value: 'json' },
                  { label: t('Visual Diff Preview'), value: 'diff', disabled: !importDiffCommand },
                ]}
              />
            ) : null}
          </Space>

          {importTab === 'json' ? (
            <>
              <Space wrap>
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={t('Create new workflow (or pick existing to overwrite)')}
                  value={importTargetWfId}
                  onChange={handleSelectImportTarget}
                  style={{ width: 320 }}
                  options={workflows.map((w) => ({ label: `${w.name} (#${w.id})`, value: String(w.id) }))}
                />
                <Input
                  placeholder={t('Optional override workflow name')}
                  value={importNameOverride}
                  onChange={(e) => setImportNameOverride(e.target.value)}
                  style={{ width: 240 }}
                />
                <Space size={6}>
                  <Switch checked={importActivate} onChange={setImportActivate} />
                  <Typography.Text>{t('Activate after import')}</Typography.Text>
                </Space>
              </Space>
              <Input.TextArea
                rows={12}
                placeholder='{"name": "My Workflow", "nodes": [...], "connections": {...}}'
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                style={{ fontFamily: 'monospace', fontSize: 12 }}
              />
            </>
          ) : (
            <div style={{ height: 480, border: '1px solid #f0f0f0', borderRadius: 6, overflow: 'hidden' }}>
              <N8nEmbeddedPreview
                previewUrl={currentInstance?.previewUrl}
                mode="diff"
                command={importDiffCommand}
                height={435}
                title={t('Import Diff Preview')}
              />
            </div>
          )}
        </Space>
      </Modal>

      {/* Assign Workflow Tags Modal */}
      <Modal
        title={`${t('Manage Tags')}: ${tagModalWf?.name || ''}`}
        open={Boolean(tagModalWf)}
        onOk={handleSaveWorkflowTags}
        confirmLoading={savingTags}
        onCancel={() => setTagModalWf(null)}
        destroyOnClose
      >
        <Select
          mode="multiple"
          style={{ width: '100%' }}
          placeholder={t('Select tags')}
          value={selectedTagIds}
          onChange={(vals) => setSelectedTagIds(vals.map(String))}
          options={tags.map((tg) => ({ label: tg.name, value: String(tg.id) }))}
        />
      </Modal>

      {/* Provisioned Test Runner Summary Modal */}
      <Modal
        title={t('Test Runner Workflow Ready')}
        open={Boolean(provisionedInfo)}
        onCancel={() => setProvisionedInfo(null)}
        footer={[
          <Button key="close" type="primary" onClick={() => setProvisionedInfo(null)}>
            {t('Close')}
          </Button>,
        ]}
        width={580}
      >
        {provisionedInfo ? (
          <Space direction="vertical" size={8} style={{ width: '100%', marginTop: 8 }}>
            <div>
              <Typography.Text type="secondary">{t('Workflow')}: </Typography.Text>
              <Typography.Text strong>{provisionedInfo.name}</Typography.Text>{' '}
              <Tag color="green">#{provisionedInfo.workflowId}</Tag>
            </div>
            <Alert
              showIcon
              type="info"
              message={t('This template checks GET /api/app:getInfo only. Other cases require a separate runner.')}
            />
            {provisionedInfo.webhookUrl ? (
              <div>
                <Typography.Text type="secondary">
                  {t('Runner Webhook URL (for Test Manager Outbound Webhook)')}:
                </Typography.Text>
                <Typography.Paragraph copyable code style={{ marginBottom: 0, marginTop: 4 }}>
                  {provisionedInfo.webhookUrl}
                </Typography.Paragraph>
              </div>
            ) : null}
          </Space>
        ) : null}
      </Modal>
    </div>
  );
};
