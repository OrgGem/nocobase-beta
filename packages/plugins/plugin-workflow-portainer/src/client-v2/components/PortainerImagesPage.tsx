/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  BranchesOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  DeleteOutlined,
  EyeOutlined,
  ReloadOutlined,
  TagOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  PORTAINER_RESOURCE,
} from '../../shared/constants';
import type {
  ImageUsageFilter,
  PortainerEndpointSummary,
  PortainerGitPipelineRecord,
  PortainerImageCleanupCandidate,
  PortainerImageCleanupResult,
  PortainerImagesListResponse,
  PortainerImageSummary,
  PortainerInstanceSummary,
} from '../../shared/types';
import { useT } from '../locale';
import { formatBytes } from './StackDetailDrawer';

interface RetagFormValues {
  sourceTag?: string;
  repository: string;
  tag: string;
  removeOldTag: boolean;
}

interface CleanupFormValues {
  endpointId?: number;
  repositoryFilter?: string;
  keepLatestCount: number;
  maxAgeDays: number;
  protectedTags: string;
  removeDangling: boolean;
  pruneBuildCache: boolean;
}

function splitTagDisplay(repoTag: string): { repository: string; tag: string } {
  const lastSlash = repoTag.lastIndexOf('/');
  const lastColon = repoTag.lastIndexOf(':');
  if (lastColon > lastSlash) {
    return {
      repository: repoTag.slice(0, lastColon),
      tag: repoTag.slice(lastColon + 1),
    };
  }
  return { repository: repoTag, tag: 'latest' };
}

function extractErrorMsg(err: unknown, fallback: string): string {
  const errObj = err as { response?: { data?: { errors?: Array<{ message?: string }> } }; message?: string };
  return errObj?.response?.data?.errors?.[0]?.message || errObj?.message || fallback;
}

export interface PortainerImagesPanelProps {
  fixedPipeline?: PortainerGitPipelineRecord | null;
}

export function PortainerImagesPanel({ fixedPipeline = null }: PortainerImagesPanelProps) {
  const t = useT();
  const api = useApp().apiClient;
  const headingId = useId();
  const previewHeadingId = useId();

  const [retagForm] = Form.useForm<RetagFormValues>();
  const [cleanupForm] = Form.useForm<CleanupFormValues>();

  const [instances, setInstances] = useState<PortainerInstanceSummary[]>([]);
  const [endpoints, setEndpoints] = useState<PortainerEndpointSummary[]>([]);
  const [pipelines, setPipelines] = useState<PortainerGitPipelineRecord[]>([]);

  const [selectedPipelineId, setSelectedPipelineId] = useState<number | undefined>(fixedPipeline?.id);
  const [selectedInstanceId, setSelectedInstanceId] = useState<number | undefined>(
    fixedPipeline?.buildInstanceId ?? undefined,
  );
  const [selectedEndpointId, setSelectedEndpointId] = useState<number | undefined>(
    fixedPipeline?.buildEndpointId ?? undefined,
  );
  const [usageFilter, setUsageFilter] = useState<ImageUsageFilter>('all');
  const [repositoryFilter, setRepositoryFilter] = useState<string | undefined>(undefined);
  const [tagFilter, setTagFilter] = useState<string | undefined>(undefined);
  const [serviceFilter, setServiceFilter] = useState<string | undefined>(undefined);
  const [searchText, setSearchText] = useState<string>('');
  const [pageSize, setPageSize] = useState<number>(15);

  const [listData, setListData] = useState<PortainerImagesListResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [retagTarget, setRetagTarget] = useState<PortainerImageSummary | null>(null);
  const [retagging, setRetagging] = useState(false);
  const [deletingRef, setDeletingRef] = useState<string | null>(null);

  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [previewingCleanup, setPreviewingCleanup] = useState(false);
  const [executingCleanup, setExecutingCleanup] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<PortainerImageCleanupResult | null>(null);

  const activePipeline = useMemo(() => {
    if (fixedPipeline) return fixedPipeline;
    if (!selectedPipelineId) return null;
    return pipelines.find((p) => p.id === selectedPipelineId) ?? null;
  }, [fixedPipeline, pipelines, selectedPipelineId]);

  const loadMetadata = useCallback(async () => {
    if (fixedPipeline) {
      return;
    }
    try {
      const [instRes, pipeRes] = await Promise.all([
        api
          .request<{ data?: PortainerInstanceSummary[] }>({
            url: `${PORTAINER_RESOURCE}:listInstances`,
            method: 'get',
          })
          .catch(() => ({ data: { data: [] } })),
        api
          .request<{ data?: PortainerGitPipelineRecord[] }>({
            url: `${PORTAINER_RESOURCE}:listPipelines`,
            method: 'get',
          })
          .catch(() => ({ data: { data: [] } })),
      ]);
      const instList = Array.isArray(instRes?.data?.data) ? instRes.data.data : [];
      const pipeList = Array.isArray(pipeRes?.data?.data) ? pipeRes.data.data : [];
      setInstances(instList);
      setPipelines(pipeList);
      if (instList.length > 0 && !selectedInstanceId) {
        const def = instList.find((i) => i.isDefault) ?? instList[0];
        setSelectedInstanceId(def.id);
      }
    } catch {
      // Handled per-action when listing images
    }
  }, [api, fixedPipeline, selectedInstanceId]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    if (fixedPipeline) {
      setSelectedPipelineId(fixedPipeline.id);
      setSelectedInstanceId(fixedPipeline.buildInstanceId ?? undefined);
      setSelectedEndpointId(fixedPipeline.buildEndpointId ?? undefined);
    }
  }, [fixedPipeline]);

  const loadEndpoints = useCallback(
    async (instId?: number) => {
      if (fixedPipeline) return;
      try {
        const res = await api.request<{ data?: PortainerEndpointSummary[] }>({
          url: `${PORTAINER_RESOURCE}:listEndpoints`,
          method: 'get',
          params: instId ? { instanceId: instId } : {},
        });
        const epList = Array.isArray(res?.data?.data) ? res.data.data : [];
        setEndpoints(epList);
      } catch {
        setEndpoints([]);
      }
    },
    [api, fixedPipeline],
  );

  useEffect(() => {
    if (!fixedPipeline && (selectedInstanceId || instances.length > 0)) {
      loadEndpoints(selectedInstanceId);
    }
  }, [fixedPipeline, instances.length, loadEndpoints, selectedInstanceId]);

  const loadImages = useCallback(async () => {
    const effectivePipelineId = fixedPipeline?.id ?? selectedPipelineId;
    if (!effectivePipelineId && !selectedInstanceId && instances.length === 0) {
      return;
    }
    setLoading(true);
    try {
      const res = await api.request<{ data?: PortainerImagesListResponse }>({
        url: `${PORTAINER_RESOURCE}:listImages`,
        method: 'get',
        params: {
          ...(effectivePipelineId ? { pipelineId: effectivePipelineId } : {}),
          ...(selectedInstanceId ? { instanceId: selectedInstanceId } : {}),
          ...(selectedEndpointId ? { endpointId: selectedEndpointId } : {}),
          usageFilter,
          ...(repositoryFilter ? { repository: repositoryFilter } : {}),
          ...(tagFilter ? { tag: tagFilter } : {}),
          ...(serviceFilter ? { containerService: serviceFilter } : {}),
          ...(searchText.trim() ? { search: searchText.trim() } : {}),
        },
      });
      const data = res?.data?.data;
      if (data) {
        setListData(data);
        if (Array.isArray(data.endpoints) && data.endpoints.length > 0) {
          setEndpoints(data.endpoints);
        }
      }
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to load Docker images from Portainer')));
    } finally {
      setLoading(false);
    }
  }, [
    api,
    fixedPipeline?.id,
    instances.length,
    repositoryFilter,
    searchText,
    selectedEndpointId,
    selectedInstanceId,
    selectedPipelineId,
    serviceFilter,
    t,
    tagFilter,
    usageFilter,
  ]);

  useEffect(() => {
    loadImages();
  }, [loadImages]);

  const derivedFilterOptions = useMemo(() => {
    const repoSet = new Set<string>();
    const tagSet = new Set<string>();
    const svcSet = new Set<string>();
    for (const img of listData?.images ?? []) {
      for (const r of img.repositories) {
        if (r) repoSet.add(r);
      }
      for (const rt of img.repoTags) {
        const { tag } = splitTagDisplay(rt);
        if (tag) tagSet.add(tag);
      }
      for (const c of img.usedByContainers) {
        if (c.serviceName) svcSet.add(c.serviceName);
        if (c.name) svcSet.add(c.name);
      }
    }
    return {
      repositories: Array.from(repoSet).sort((a, b) => a.localeCompare(b)),
      tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
      services: Array.from(svcSet).sort((a, b) => a.localeCompare(b)),
    };
  }, [listData?.images]);

  const openRetagModal = (img: PortainerImageSummary) => {
    setRetagTarget(img);
    const firstTag = img.repoTags[0];
    const parsed = firstTag
      ? splitTagDisplay(firstTag)
      : { repository: listData?.matchedRepositories?.[0] ?? '', tag: 'latest' };
    retagForm.resetFields();
    retagForm.setFieldsValue({
      sourceTag: firstTag ?? undefined,
      repository: parsed.repository,
      tag: parsed.tag,
      removeOldTag: false,
    });
  };

  const handleRetagSubmit = async () => {
    if (!retagTarget || !listData) return;
    const epId = retagTarget.endpointId ?? selectedEndpointId ?? listData.endpointId ?? endpoints[0]?.id;
    if (!epId) {
      message.warning(t('Please select an environment (Endpoint)'));
      return;
    }
    let values: RetagFormValues;
    try {
      values = await retagForm.validateFields();
    } catch {
      return;
    }

    setRetagging(true);
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:retagImage`,
        method: 'post',
        data: {
          instanceId: listData.instanceId,
          endpointId: epId,
          imageId: retagTarget.id,
          repository: values.repository.trim(),
          tag: values.tag.trim(),
          ...(values.removeOldTag && values.sourceTag ? { removeSourceTag: values.sourceTag } : {}),
        },
      });
      message.success(
        t('Image tagged as {{ref}}', {
          ref: `${values.repository.trim()}:${values.tag.trim()}`,
        }),
      );
      setRetagTarget(null);
      await loadImages();
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to retag image')));
    } finally {
      setRetagging(false);
    }
  };

  const handleDeleteRef = async (img: PortainerImageSummary, targetRef: string) => {
    if (!listData) return;
    const epId = img.endpointId ?? selectedEndpointId ?? listData.endpointId ?? endpoints[0]?.id;
    if (!epId) {
      message.warning(t('Please select an environment (Endpoint)'));
      return;
    }
    const delKey = `${epId}:${targetRef}`;
    setDeletingRef(delKey);
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:deleteImage`,
        method: 'post',
        data: {
          instanceId: listData.instanceId,
          endpointId: epId,
          targetRef,
          force: false,
        },
      });
      message.success(t('Deleted {{ref}}', { ref: targetRef }));
      await loadImages();
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to delete image')));
    } finally {
      setDeletingRef(null);
    }
  };

  const openCleanupModal = () => {
    setCleanupPreview(null);
    cleanupForm.resetFields();
    const defaultEp = selectedEndpointId ?? listData?.endpointId ?? endpoints[0]?.id;
    cleanupForm.setFieldsValue({
      endpointId: defaultEp ?? undefined,
      repositoryFilter:
        activePipeline?.imageRepoFilter ||
        (listData?.matchedRepositories?.length ? listData.matchedRepositories.join(', ') : ''),
      keepLatestCount: activePipeline?.imageKeepCount ?? DEFAULT_IMAGE_KEEP_COUNT,
      maxAgeDays: activePipeline?.imageMaxAgeDays ?? DEFAULT_IMAGE_MAX_AGE_DAYS,
      protectedTags: activePipeline?.imageProtectedTags ?? DEFAULT_PROTECTED_IMAGE_TAGS,
      removeDangling: activePipeline ? activePipeline.imagePruneDangling : true,
      pruneBuildCache: activePipeline ? activePipeline.imagePruneBuildCache : false,
    });
    setCleanupOpen(true);
  };

  const runCleanupAction = async (dryRun: boolean) => {
    if (!listData) return;
    let values: CleanupFormValues;
    try {
      values = await cleanupForm.validateFields();
    } catch {
      return;
    }

    const effectivePipelineId = fixedPipeline?.id ?? selectedPipelineId;
    const targetEndpointId = values.endpointId ?? selectedEndpointId ?? listData.endpointId ?? endpoints[0]?.id;
    if (!effectivePipelineId && !targetEndpointId) {
      message.warning(t('Please select an environment (Endpoint)'));
      return;
    }

    if (dryRun) {
      setPreviewingCleanup(true);
    } else {
      setExecutingCleanup(true);
    }
    try {
      const res = await api.request<{ data?: PortainerImageCleanupResult }>({
        url: `${PORTAINER_RESOURCE}:cleanupImages`,
        method: 'post',
        data: {
          instanceId: listData.instanceId,
          ...(targetEndpointId ? { endpointId: targetEndpointId } : {}),
          ...(effectivePipelineId ? { pipelineId: effectivePipelineId } : {}),
          repositoryFilter: values.repositoryFilter ?? '',
          keepLatestCount: values.keepLatestCount,
          maxAgeDays: values.maxAgeDays,
          protectedTags: values.protectedTags,
          removeDangling: values.removeDangling,
          pruneBuildCache: values.pruneBuildCache,
          dryRun,
        },
      });
      const result = res?.data?.data;
      if (result) {
        setCleanupPreview(result);
        if (!dryRun) {
          message.success(
            t('Cleanup finished: deleted {{count}} image(s), reclaimed {{size}}', {
              count: result.deletedImagesCount + result.untaggedCount,
              size: formatBytes(result.totalReclaimedBytes),
            }),
          );
          await loadImages();
        }
      }
    } catch (error) {
      message.error(extractErrorMsg(error, t('Failed to run image cleanup')));
    } finally {
      setPreviewingCleanup(false);
      setExecutingCleanup(false);
    }
  };

  const columns: ColumnsType<PortainerImageSummary> = [
    {
      title: t('Image'),
      key: 'image',
      width: 220,
      render: (_val, img) => (
        <Space direction="vertical" size={2}>
          {img.repositories.length > 0 ? (
            img.repositories.map((repo) => (
              <Typography.Text key={repo} strong style={{ wordBreak: 'break-all' }}>
                {repo}
              </Typography.Text>
            ))
          ) : (
            <Typography.Text type="secondary">{'<none>'}</Typography.Text>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            ID: <Typography.Text code>{img.shortId}</Typography.Text>
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Repository & Tags'),
      key: 'tags',
      width: 280,
      render: (_val, img) => {
        const epId = img.endpointId ?? selectedEndpointId ?? listData?.endpointId ?? 0;
        return (
          <Space direction="vertical" size={4} style={{ maxWidth: '100%' }}>
            {img.dangling ? (
              <Tag color="warning">
                {'<none>:<none>'} ({t('Dangling')})
              </Tag>
            ) : (
              <Space direction="vertical" size={4} style={{ maxWidth: '100%' }}>
                {img.repoTags.map((rt) => {
                  const { tag } = splitTagDisplay(rt);
                  return (
                    <Space key={rt} size={4} wrap>
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        {tag}
                      </Tag>
                      <Tag
                        color="geekblue"
                        style={{ marginInlineEnd: 0, whiteSpace: 'normal', wordBreak: 'break-all' }}
                      >
                        {rt}
                      </Tag>
                      {img.repoTags.length > 1 ? (
                        <Popconfirm
                          title={t('Remove tag {{tag}} from this image?', { tag: rt })}
                          onConfirm={() => {
                            handleDeleteRef(img, rt);
                          }}
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            htmlType="button"
                            loading={deletingRef === `${epId}:${rt}`}
                            aria-label={`${t('Untag')} ${rt}`}
                            style={{ paddingInline: 4 }}
                          >
                            {t('Untag')}
                          </Button>
                        </Popconfirm>
                      ) : null}
                    </Space>
                  );
                })}
              </Space>
            )}
          </Space>
        );
      },
    },
    {
      title: t('Environment (Endpoint)'),
      key: 'endpoint',
      width: 155,
      render: (_val, img) => {
        const epId = img.endpointId ?? listData?.endpointId;
        const epName = img.endpointName ?? (epId ? endpoints.find((item) => item.id === epId)?.name : undefined);
        if (!epId && !epName) {
          return <Typography.Text type="secondary">-</Typography.Text>;
        }
        return <Tag color="cyan">{epName ? `${epName} (#${epId})` : `#${epId}`}</Tag>;
      },
    },
    {
      title: t('Usage & Container Service'),
      key: 'usage',
      width: 250,
      render: (_val, img) =>
        img.inUse ? (
          <Space direction="vertical" size={4}>
            <Tag color="success" icon={<CheckCircleOutlined aria-hidden="true" />}>
              {t('In Use')}
            </Tag>
            {img.usedByContainers.length > 0 ? (
              <Space direction="vertical" size={2}>
                {img.usedByContainers.map((c) => (
                  <Space key={c.id || c.name} size={4} wrap>
                    {c.serviceName ? <Tag color="geekblue">{c.serviceName}</Tag> : null}
                    <Typography.Text style={{ fontSize: 12 }}>{c.name}</Typography.Text>
                    {c.stackName ? (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        ({c.stackName})
                      </Typography.Text>
                    ) : null}
                    <Tag color={c.state === 'running' ? 'green' : 'default'}>{c.state}</Tag>
                  </Space>
                ))}
              </Space>
            ) : null}
          </Space>
        ) : (
          <Tag>{t('Unused')}</Tag>
        ),
    },
    {
      title: t('Flow / Commit Build'),
      key: 'flow',
      width: 195,
      render: (_val, img) =>
        img.matchedRun ? (
          <Space direction="vertical" size={2}>
            <Space size={4} wrap>
              <Tag color="purple">#{img.matchedRun.runId}</Tag>
              <BranchesOutlined aria-hidden="true" />
              <Typography.Text style={{ fontSize: 12 }}>{img.matchedRun.branch}</Typography.Text>
              <Typography.Text code style={{ fontSize: 12 }}>
                {img.matchedRun.commitSha.slice(0, 7)}
              </Typography.Text>
            </Space>
            {img.matchedRun.pipelineName ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {img.matchedRun.pipelineName}
              </Typography.Text>
            ) : null}
          </Space>
        ) : (
          <Typography.Text type="secondary">-</Typography.Text>
        ),
    },
    {
      title: t('Size'),
      dataIndex: 'sizeBytes',
      key: 'sizeBytes',
      width: 105,
      render: (bytes: number) => <Typography.Text strong>{formatBytes(bytes)}</Typography.Text>,
    },
    {
      title: t('Created at'),
      dataIndex: 'created',
      key: 'created',
      width: 170,
      render: (created?: number) => (created ? new Date(created * 1000).toLocaleString() : '-'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 185,
      fixed: 'right',
      render: (_val, img) => {
        const primaryLabel = img.repoTags[0] || img.shortId;
        const deleteTarget = img.repoTags.length === 1 ? img.repoTags[0] : img.id;
        const epId = img.endpointId ?? selectedEndpointId ?? listData?.endpointId ?? 0;
        return (
          <Space size="small" wrap>
            <Button
              size="small"
              htmlType="button"
              icon={<TagOutlined aria-hidden="true" />}
              aria-label={`${t('Retag')} ${primaryLabel}`}
              onClick={() => openRetagModal(img)}
            >
              {t('Retag')}
            </Button>
            <Popconfirm
              title={t('Delete unused image {{ref}}?', { ref: primaryLabel })}
              disabled={img.inUse}
              onConfirm={() => {
                handleDeleteRef(img, deleteTarget);
              }}
            >
              <Button
                size="small"
                danger
                htmlType="button"
                disabled={img.inUse}
                loading={deletingRef === `${epId}:${deleteTarget}`}
                icon={<DeleteOutlined aria-hidden="true" />}
                aria-label={`${t('Delete')} ${primaryLabel}`}
              >
                {t('Delete')}
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const candidateColumns: ColumnsType<PortainerImageCleanupCandidate> = [
    {
      title: t('Image / Tag'),
      key: 'ref',
      render: (_v, row) => (
        <Space size={4} wrap>
          {row.dangling ? (
            <Tag color="warning">{'<none>:<none>'}</Tag>
          ) : (
            row.repoTags.map((rt) => <Tag key={rt}>{rt}</Tag>)
          )}
          <Typography.Text code style={{ fontSize: 12 }}>
            {row.shortId}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Action'),
      dataIndex: 'decision',
      key: 'decision',
      width: 145,
      render: (decision: PortainerImageCleanupCandidate['decision']) => {
        if (decision === 'delete_image') return <Tag color="error">{t('Will Delete')}</Tag>;
        if (decision === 'untag_only') return <Tag color="orange">{t('Untag Only')}</Tag>;
        if (decision === 'keep_in_use') return <Tag color="success">{t('Keep (In Use)')}</Tag>;
        if (decision === 'keep_protected') return <Tag color="blue">{t('Keep (Protected)')}</Tag>;
        return <Tag>{t('Keep (Rule)')}</Tag>;
      },
    },
    {
      title: t('Size'),
      dataIndex: 'sizeBytes',
      key: 'sizeBytes',
      width: 100,
      render: (bytes: number) => (bytes > 0 ? formatBytes(bytes) : '-'),
    },
    {
      title: t('Reason'),
      dataIndex: 'reason',
      key: 'reason',
    },
  ];

  const summary = listData?.summary;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <div role="search" aria-label={t('Filter Docker images')}>
        <Flex gap="small" wrap="wrap" align="center" justify="space-between">
          <Flex gap="small" wrap="wrap" align="center" style={{ flex: 1 }}>
            {!fixedPipeline ? (
              <>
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
                    setSelectedEndpointId(undefined);
                    setSelectedPipelineId(undefined);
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
                  }}
                />

                <Select<number>
                  allowClear
                  style={{ minWidth: 210 }}
                  placeholder={t('Filter by Git Flow / Pipeline')}
                  aria-label={t('Filter by Git Flow / Pipeline')}
                  value={selectedPipelineId}
                  options={pipelines.map((p) => ({
                    value: p.id,
                    label: `${p.name} (${p.branch})`,
                  }))}
                  onChange={(pipeId) => {
                    setSelectedPipelineId(pipeId);
                    const matched = pipelines.find((p) => p.id === pipeId);
                    if (matched) {
                      if (matched.buildInstanceId) setSelectedInstanceId(matched.buildInstanceId);
                      setSelectedEndpointId(matched.buildEndpointId ?? undefined);
                    }
                  }}
                />
              </>
            ) : null}

            <Select<ImageUsageFilter>
              style={{ width: 170 }}
              value={usageFilter}
              aria-label={t('Usage Status')}
              options={[
                { value: 'all', label: t('All images') },
                { value: 'unused', label: t('Unused only') },
                { value: 'in_use', label: t('In use only') },
                { value: 'dangling', label: t('Dangling (<none>)') },
              ]}
              onChange={(val) => setUsageFilter(val)}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 185 }}
              placeholder={t('Filter by Image')}
              aria-label={t('Filter by Image')}
              value={repositoryFilter}
              options={derivedFilterOptions.repositories.map((repo) => ({ value: repo, label: repo }))}
              onChange={(val) => setRepositoryFilter(val)}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 145 }}
              placeholder={t('Filter by Tag')}
              aria-label={t('Filter by Tag')}
              value={tagFilter}
              options={derivedFilterOptions.tags.map((tg) => ({ value: tg, label: tg }))}
              onChange={(val) => setTagFilter(val)}
            />

            <Select<string>
              allowClear
              showSearch
              style={{ minWidth: 185 }}
              placeholder={t('Filter by Container / Service')}
              aria-label={t('Filter by Container / Service')}
              value={serviceFilter}
              options={derivedFilterOptions.services.map((svc) => ({ value: svc, label: svc }))}
              onChange={(val) => setServiceFilter(val)}
            />

            <Input
              allowClear
              style={{ width: 220 }}
              placeholder={t('Search repo, tag, SHA, ID...')}
              aria-label={t('Search repo, tag, SHA, ID...')}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </Flex>

          <Space size="small" wrap>
            <Button
              htmlType="button"
              icon={<ReloadOutlined aria-hidden="true" />}
              loading={loading}
              onClick={() => {
                loadImages();
              }}
            >
              {t('Refresh')}
            </Button>
            <Button
              type="primary"
              htmlType="button"
              icon={<ClearOutlined aria-hidden="true" />}
              disabled={!listData}
              onClick={openCleanupModal}
            >
              {t('Cleanup Unused Rule')}
            </Button>
          </Space>
        </Flex>
      </div>

      {listData?.matchedRepositories && listData.matchedRepositories.length > 0 ? (
        <Alert
          type="info"
          showIcon
          message={
            <Space size={4} wrap>
              <span>{t('Detected repositories for this flow')}:</span>
              {listData.matchedRepositories.map((r) => (
                <Tag key={r} color="blue">
                  {r}
                </Tag>
              ))}
            </Space>
          }
        />
      ) : null}

      <Flex gap="small" wrap="wrap">
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic title={t('Total Images')} value={summary?.totalCount ?? 0} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {formatBytes(summary?.totalSizeBytes ?? 0)}
          </Typography.Text>
        </Card>
        <Card size="small" style={{ flex: '1 1 180px' }}>
          <Statistic title={t('In-Use Images')} value={summary?.inUseCount ?? 0} valueStyle={{ color: '#389e0d' }} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('Protected from deletion')}
          </Typography.Text>
        </Card>
        <Card size="small" style={{ flex: '1 1 200px' }}>
          <Statistic
            title={t('Unused Images (Reclaimable)')}
            value={summary?.unusedCount ?? 0}
            valueStyle={{ color: (summary?.unusedCount ?? 0) > 0 ? '#d46b08' : undefined }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {formatBytes(summary?.unusedSizeBytes ?? 0)}
          </Typography.Text>
        </Card>
        <Card size="small" style={{ flex: '1 1 160px' }}>
          <Statistic title={t('Dangling (<none>)')} value={summary?.danglingCount ?? 0} />
        </Card>
      </Flex>

      <div>
        <Typography.Title level={5} id={headingId} style={{ marginTop: 0, marginBottom: 8 }}>
          {activePipeline ? `${t('Docker Images')} — ${activePipeline.name}` : t('Docker Images')}
        </Typography.Title>
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={headingId}
          style={{ overflowX: 'auto', maxInlineSize: '100%' }}
        >
          <Table<PortainerImageSummary>
            rowKey={(img) => `${img.endpointId ?? 0}:${img.id}`}
            size="small"
            loading={loading}
            columns={columns}
            dataSource={listData?.images ?? []}
            pagination={{
              pageSize,
              showSizeChanger: true,
              pageSizeOptions: ['10', '15', '30', '50'],
              onChange: (_page, nextSize) => setPageSize(nextSize),
            }}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: <Empty description={t('No Docker images found matching current filter')} /> }}
          />
        </div>
      </div>

      <Modal
        open={Boolean(retagTarget)}
        title={t('Retag / Add Image Tag')}
        onCancel={() => setRetagTarget(null)}
        destroyOnClose
        footer={
          <Flex justify="flex-end" gap="small">
            <Button htmlType="button" onClick={() => setRetagTarget(null)}>
              {t('Cancel')}
            </Button>
            <Button
              type="primary"
              loading={retagging}
              onClick={() => {
                handleRetagSubmit();
              }}
            >
              {t('Apply Tag')}
            </Button>
          </Flex>
        }
      >
        <Form form={retagForm} layout="vertical" validateTrigger={['onBlur', 'onSubmit']}>
          {retagTarget && retagTarget.repoTags.length > 0 ? (
            <Form.Item name="sourceTag" label={t('Existing tag on image')}>
              <Select
                options={retagTarget.repoTags.map((rt) => ({ value: rt, label: rt }))}
                onChange={(selected) => {
                  const parsed = splitTagDisplay(selected);
                  retagForm.setFieldValue('repository', parsed.repository);
                  retagForm.setFieldValue('tag', parsed.tag);
                }}
              />
            </Form.Item>
          ) : null}

          <Form.Item
            name="repository"
            label={t('Target repository')}
            rules={[{ required: true, message: t('Repository is required') }]}
            extra={t('Example: registry.local/org/portal')}
          >
            <Input placeholder="registry.local/org/app" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>

          <Form.Item
            name="tag"
            label={t('New tag name')}
            rules={[{ required: true, message: t('Tag name is required') }]}
            extra={t('Example: v1.2.0, stable, prod')}
          >
            <Input placeholder="v1.0.0" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>

          {retagTarget && retagTarget.repoTags.length > 0 ? (
            <Form.Item name="removeOldTag" valuePropName="checked" style={{ marginBottom: 0 }}>
              <Checkbox>{t('Remove selected old tag after applying new tag (rename tag)')}</Checkbox>
            </Form.Item>
          ) : null}
        </Form>
      </Modal>

      <Modal
        open={cleanupOpen}
        width={820}
        title={t('Cleanup Unused Images by Retention Rule')}
        onCancel={() => setCleanupOpen(false)}
        destroyOnClose
        footer={
          <Flex justify="space-between" align="center" wrap="wrap" gap="small">
            <Button
              htmlType="button"
              icon={<EyeOutlined aria-hidden="true" />}
              loading={previewingCleanup}
              onClick={() => {
                runCleanupAction(true);
              }}
            >
              {t('Preview (Dry Run)')}
            </Button>
            <Space>
              <Button htmlType="button" onClick={() => setCleanupOpen(false)}>
                {t('Close')}
              </Button>
              <Popconfirm
                title={t('Delete unused images matching this rule on Portainer?')}
                onConfirm={() => {
                  runCleanupAction(false);
                }}
              >
                <Button
                  type="primary"
                  danger
                  htmlType="button"
                  loading={executingCleanup}
                  icon={<DeleteOutlined aria-hidden="true" />}
                >
                  {t('Execute Cleanup')}
                </Button>
              </Popconfirm>
            </Space>
          </Flex>
        }
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={t(
            'Images currently used by any running or stopped container are strictly protected and never deleted. Use Preview (Dry Run) first to inspect exact candidates and reclaimable disk space.',
          )}
        />

        <Form form={cleanupForm} layout="vertical" validateTrigger={['onBlur', 'onSubmit']}>
          {!fixedPipeline && !selectedPipelineId && endpoints.length > 1 ? (
            <Form.Item
              name="endpointId"
              label={t('Environment (Endpoint)')}
              rules={[{ required: true, message: t('Please select an environment (Endpoint)') }]}
            >
              <Select
                options={endpoints.map((ep) => ({
                  value: ep.id,
                  label: `${ep.name} (#${ep.id})`,
                }))}
              />
            </Form.Item>
          ) : null}

          <Form.Item
            name="repositoryFilter"
            label={t('Repository filter (optional, comma-separated or * wildcard)')}
            extra={t(
              'Leave empty to apply across all repositories on this endpoint (or auto-scoped repositories when a Flow is selected).',
            )}
          >
            <Input
              placeholder="registry.local/portal, myorg/*"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Form.Item>

          <Flex gap="middle" wrap="wrap">
            <Form.Item
              name="keepLatestCount"
              label={t('Keep latest N images per repository')}
              style={{ flex: '1 1 220px' }}
            >
              <InputNumber min={0} max={500} style={{ width: '100%' }} />
            </Form.Item>

            <Form.Item
              name="maxAgeDays"
              label={t('Only delete images older than N days (0 = any age)')}
              style={{ flex: '1 1 240px' }}
            >
              <InputNumber min={0} max={3650} style={{ width: '100%' }} />
            </Form.Item>
          </Flex>

          <Form.Item name="protectedTags" label={t('Protected tags (never delete, supports * wildcard)')}>
            <Input
              placeholder="latest,prod,production,stable,release-*"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Form.Item>

          <Space size="large" wrap>
            <Form.Item name="removeDangling" valuePropName="checked" style={{ marginBottom: 0 }}>
              <Checkbox>{t('Remove unused dangling (<none>) images')}</Checkbox>
            </Form.Item>
            <Form.Item name="pruneBuildCache" valuePropName="checked" style={{ marginBottom: 0 }}>
              <Checkbox>{t('Prune unused Docker BuildKit build cache')}</Checkbox>
            </Form.Item>
          </Space>
        </Form>

        {cleanupPreview ? (
          <div style={{ marginTop: 16 }}>
            <Alert
              type={cleanupPreview.dryRun ? 'info' : 'success'}
              showIcon
              style={{ marginBottom: 12 }}
              message={
                cleanupPreview.dryRun
                  ? t(
                      'Dry-run preview: {{del}} image(s) to delete, {{untag}} tag(s) to untag — estimated reclaimable space: {{size}}',
                      {
                        del: cleanupPreview.deletedImagesCount,
                        untag: cleanupPreview.untaggedCount,
                        size: formatBytes(cleanupPreview.totalReclaimedBytes),
                      },
                    )
                  : t('Executed cleanup: deleted {{del}} image(s), untagged {{untag}} tag(s), reclaimed {{size}}', {
                      del: cleanupPreview.deletedImagesCount,
                      untag: cleanupPreview.untaggedCount,
                      size: formatBytes(cleanupPreview.totalReclaimedBytes),
                    })
              }
            />

            <Typography.Text strong id={previewHeadingId} style={{ display: 'block', marginBottom: 6 }}>
              {t('Evaluated Images')} ({cleanupPreview.candidates.length})
            </Typography.Text>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby={previewHeadingId}
              style={{ overflowX: 'auto', maxInlineSize: '100%' }}
            >
              <Table<PortainerImageCleanupCandidate>
                rowKey={(row) => `${row.id}-${row.targetRef}-${row.decision}`}
                size="small"
                columns={candidateColumns}
                dataSource={cleanupPreview.candidates}
                pagination={{ pageSize: 8 }}
              />
            </div>
          </div>
        ) : null}
      </Modal>
    </Space>
  );
}

export function PortainerImagesPage() {
  const t = useT();
  return (
    <div style={{ padding: 24 }}>
      <Card title={t('Portainer Docker Images & Volume Retention')}>
        <PortainerImagesPanel />
      </Card>
    </div>
  );
}

export default PortainerImagesPage;
