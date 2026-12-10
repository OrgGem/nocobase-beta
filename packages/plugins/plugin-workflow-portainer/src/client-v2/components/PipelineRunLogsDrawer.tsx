/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckCircleOutlined, FileTextOutlined, ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { Alert, Button, Drawer, Empty, Flex, Select, Space, Spin, Switch, Tabs, Tag, Typography } from 'antd';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PORTAINER_RESOURCE } from '../../shared/constants';
import type { PortainerPipelineRunLogsResponse, PortainerStageLiveLogs } from '../../shared/types';
import { useT } from '../locale';
import { resolveWorkflowExecutionHref } from '../workflowRoutes';

export interface PipelineRunLogsDrawerProps {
  open: boolean;
  runId: number | null;
  pipelineName?: string;
  onClose: () => void;
}

export function PipelineRunLogsDrawer({ open, runId, pipelineName, onClose }: PipelineRunLogsDrawerProps) {
  const t = useT();
  const app = useApp();
  const api = app.apiClient;

  const [data, setData] = useState<PortainerPipelineRunLogsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [followLive, setFollowLive] = useState(true);
  const [tail, setTail] = useState<number>(200);
  const [activeTab, setActiveTab] = useState<string>('pipeline');
  const [buildContainerId, setBuildContainerId] = useState<string | undefined>(undefined);
  const [deployContainerId, setDeployContainerId] = useState<string | undefined>(undefined);

  const inFlightRef = useRef(false);
  const pipelinePreRef = useRef<HTMLPreElement | null>(null);
  const buildPreRef = useRef<HTMLPreElement | null>(null);
  const deployPreRef = useRef<HTMLPreElement | null>(null);

  const scrollActivePreToBottom = useCallback(() => {
    const target =
      activeTab === 'build'
        ? buildPreRef.current
        : activeTab === 'deploy'
          ? deployPreRef.current
          : pipelinePreRef.current;
    if (target) {
      target.scrollTop = target.scrollHeight;
    }
  }, [activeTab]);

  const fetchLogs = useCallback(
    async (options?: {
      silent?: boolean;
      overrideTail?: number;
      overrideBuildContainer?: string;
      overrideDeployContainer?: string;
    }) => {
      if (!runId || inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.request<{ data?: PortainerPipelineRunLogsResponse }>({
          url: `${PORTAINER_RESOURCE}:getPipelineRunLogs`,
          method: 'get',
          params: {
            runId,
            tail: options?.overrideTail ?? tail,
            includeLiveContainers: 'true',
            ...(options?.overrideBuildContainer ?? buildContainerId
              ? { buildContainerId: options?.overrideBuildContainer ?? buildContainerId }
              : {}),
            ...(options?.overrideDeployContainer ?? deployContainerId
              ? { deployContainerId: options?.overrideDeployContainer ?? deployContainerId }
              : {}),
          },
        });
        const payload = res?.data?.data;
        if (payload) {
          setData(payload);
          if (payload.buildLive?.selectedContainerId && !buildContainerId) {
            setBuildContainerId(payload.buildLive.selectedContainerId);
          }
          if (payload.deployLive?.selectedContainerId && !deployContainerId) {
            setDeployContainerId(payload.deployLive.selectedContainerId);
          }
          if (payload.run.state !== 'queued' && payload.run.state !== 'running') {
            setFollowLive(false);
          }
          setErrorMsg(null);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : t('Failed to load build/deploy logs');
        setErrorMsg(msg);
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [api, buildContainerId, deployContainerId, runId, t, tail],
  );

  useEffect(() => {
    if (open && runId) {
      setData(null);
      setErrorMsg(null);
      setActiveTab('pipeline');
      setBuildContainerId(undefined);
      setDeployContainerId(undefined);
      setFollowLive(true);
      fetchLogs({ silent: false });
    } else {
      setFollowLive(false);
    }
  }, [open, runId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (followLive && data) {
      scrollActivePreToBottom();
    }
  }, [data, followLive, scrollActivePreToBottom]);

  useEffect(() => {
    if (!open || !followLive || !runId) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      fetchLogs({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [fetchLogs, followLive, open, runId]);

  const run = data?.run;
  const isActive = run?.state === 'queued' || run?.state === 'running';

  const renderStateTag = (state?: string) => {
    if (!state) return null;
    if (state === 'succeeded') {
      return (
        <Tag color="success" icon={<CheckCircleOutlined aria-hidden="true" />}>
          {t('Succeeded')}
        </Tag>
      );
    }
    if (state === 'queued' || state === 'running') {
      return (
        <Tag color="processing" icon={<SyncOutlined spin aria-hidden="true" />}>
          {state === 'queued' ? t('Queued') : t('Running')}
        </Tag>
      );
    }
    return <Tag color="error">{t('Failed')}</Tag>;
  };

  const renderStageContainerPanel = (
    stageLive: PortainerStageLiveLogs | null | undefined,
    preRef: React.RefObject<HTMLPreElement | null>,
    selectedId: string | undefined,
    onSelectContainer: (nextId: string) => void,
  ) => {
    if (!stageLive) {
      return <Empty description={t('Stage container logs are not available yet')} />;
    }

    const latestDeployMsg =
      stageLive.deploymentMessages && stageLive.deploymentMessages.length > 0
        ? stageLive.deploymentMessages[stageLive.deploymentMessages.length - 1]
        : null;

    return (
      <Space direction="vertical" size="small" style={{ width: '100%' }}>
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Space size="small" wrap>
            <Typography.Text strong>
              {stageLive.stackName} (#{stageLive.stackId})
            </Typography.Text>
            {stageLive.stackStatus === 3 ? <Tag color="processing">{t('Deploying')}</Tag> : null}
            {latestDeployMsg?.message ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {latestDeployMsg.message}
              </Typography.Text>
            ) : null}
          </Space>

          {stageLive.containers.length > 0 ? (
            <Space size="small">
              <Typography.Text type="secondary">{t('Container / Service')}:</Typography.Text>
              <Select<string>
                size="small"
                style={{ minWidth: 240 }}
                aria-label={t('Container / Service')}
                value={selectedId ?? stageLive.selectedContainerId ?? undefined}
                options={stageLive.containers.map((c) => ({
                  value: c.id,
                  label: `${c.name || c.id} (${c.state})`,
                }))}
                onChange={(val) => onSelectContainer(val)}
              />
            </Space>
          ) : (
            <Tag>{t('Waiting for container...')}</Tag>
          )}
        </Flex>

        <pre
          ref={preRef}
          tabIndex={0}
          role="region"
          aria-label={`${stageLive.stackName} ${t('Container Logs')}`}
          style={{
            margin: 0,
            padding: 12,
            minHeight: 320,
            maxHeight: 540,
            overflow: 'auto',
            borderRadius: 6,
            background: '#141414',
            color: '#d9f7be',
            fontSize: 12,
            lineHeight: 1.55,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {stageLive.containerLogs || t('No log output')}
        </pre>
      </Space>
    );
  };

  return (
    <Drawer
      open={open}
      width={900}
      onClose={onClose}
      title={
        <Space size="small" wrap>
          <FileTextOutlined aria-hidden="true" />
          <span>
            {t('Build & Deploy Logs')}
            {runId ? ` — #${runId}` : ''}
            {pipelineName || data?.pipelineName ? ` (${pipelineName || data?.pipelineName})` : ''}
          </span>
          {renderStateTag(run?.state)}
          {run?.currentStage ? <Tag color="geekblue">{run.currentStage}</Tag> : null}
        </Space>
      }
      extra={
        <Space size="small" wrap>
          {run?.executionId != null ? (
            <Button
              size="small"
              type="link"
              href={resolveWorkflowExecutionHref(run.executionId, app)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {`${t('Execution')} #${run.executionId}`}
            </Button>
          ) : null}
          <Space size={6}>
            <Switch
              size="small"
              checked={followLive}
              aria-label={t('Follow live logs')}
              onChange={(checked) => setFollowLive(checked)}
            />
            <Typography.Text style={{ fontSize: 12 }}>
              {isActive ? t('Follow live (2.5s)') : t('Auto-refresh')}
            </Typography.Text>
          </Space>

          <Select<number>
            size="small"
            style={{ width: 110 }}
            value={tail}
            aria-label={t('Tail lines')}
            options={[
              { value: 100, label: '100' },
              { value: 200, label: '200' },
              { value: 500, label: '500' },
              { value: 1000, label: '1000' },
            ]}
            onChange={(nextTail) => {
              setTail(nextTail);
              fetchLogs({ silent: false, overrideTail: nextTail });
            }}
          />

          <Button
            size="small"
            htmlType="button"
            icon={<ReloadOutlined aria-hidden="true" />}
            loading={loading}
            onClick={() => {
              fetchLogs({ silent: false });
            }}
          >
            {t('Refresh')}
          </Button>
        </Space>
      }
    >
      {errorMsg ? <Alert type="error" showIcon style={{ marginBottom: 12 }} message={errorMsg} /> : null}

      {loading && !data ? (
        <Flex justify="center" align="center" style={{ minHeight: 260 }}>
          <Spin size="large" />
        </Flex>
      ) : data ? (
        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key)}
          items={[
            {
              key: 'pipeline',
              label: t('Pipeline Stage Logs'),
              children: (
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  {run?.errorMessage ? (
                    <Alert type="error" showIcon message={t('Error message')} description={run.errorMessage} />
                  ) : null}
                  <pre
                    ref={pipelinePreRef}
                    tabIndex={0}
                    role="region"
                    aria-label={t('Pipeline Stage Logs')}
                    style={{
                      margin: 0,
                      padding: 12,
                      minHeight: 320,
                      maxHeight: 540,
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
                    {data.pipelineLogs ||
                      (run?.state === 'queued'
                        ? t('Run is queued and waiting for worker execution...')
                        : t('No log output'))}
                  </pre>
                </Space>
              ),
            },
            {
              key: 'build',
              label: `${t('Step 1: Build Container Logs')}${
                data.buildLive?.containers.length ? ` (${data.buildLive.containers.length})` : ''
              }`,
              children: renderStageContainerPanel(data.buildLive, buildPreRef, buildContainerId, (nextId) => {
                setBuildContainerId(nextId);
                fetchLogs({ silent: false, overrideBuildContainer: nextId });
              }),
            },
            ...(run?.deployEnabled
              ? [
                  {
                    key: 'deploy',
                    label: `${t('Step 2: Runtime Container Logs')}${
                      data.deployLive?.containers.length ? ` (${data.deployLive.containers.length})` : ''
                    }`,
                    children: renderStageContainerPanel(data.deployLive, deployPreRef, deployContainerId, (nextId) => {
                      setDeployContainerId(nextId);
                      fetchLogs({ silent: false, overrideDeployContainer: nextId });
                    }),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
    </Drawer>
  );
}

export default PipelineRunLogsDrawer;
