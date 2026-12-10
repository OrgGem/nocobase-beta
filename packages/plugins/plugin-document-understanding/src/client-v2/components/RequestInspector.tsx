// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Modal,
  Row,
  Select,
  Space,
  Tabs,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { WorkspaceRequest, RequestDocument, TERMINAL_REQUEST_STATUSES } from '../../shared/workspace';
import { errorMessage, unwrapData } from '../types';
import { useT } from '../locale';
import { extractWorkflowRouteApp, resolveWorkflowHref } from '../workflowRoutes';
import { PayloadView, SchemaFields, schemaInput } from './WorkspaceFields';

export function RequestInspector({
  id,
  roleName,
  onChange,
  onLoaded,
}: {
  id: number;
  roleName: string;
  onChange?: () => void;
  onLoaded?: (record: WorkspaceRequest) => void;
}) {
  const ctx = useFlowContext();
  const { api } = ctx;
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);
  const t = useT();
  const [record, setRecord] = useState<WorkspaceRequest>();
  const [error, setError] = useState('');
  const [review, setReview] = useState(false);
  const [reviewVersion, setReviewVersion] = useState<{ waitId: string; stateVersion?: number }>();
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<RequestDocument>();
  const [blobUrl, setBlobUrl] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [form] = Form.useForm();
  const headers = { 'X-DU-Role': roleName };

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    setRecord(undefined);
    setFile(undefined);
    setReview(false);
    async function load() {
      try {
        if (document.hidden || inFlight) return;
        inFlight = true;
        const response = await api.request({
          url: 'docUnderstanding:getRequest',
          headers: { 'X-DU-Role': roleName },
          params: { filterByTk: id },
        });
        if (cancelled) return;
        const next = unwrapData<WorkspaceRequest | undefined>(response, undefined);
        setRecord(next);
        if (next) onLoadedRef.current?.(next);
        setError('');
        if (next && TERMINAL_REQUEST_STATUSES.includes(next.status)) return;
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        inFlight = false;
      }
      if (!cancelled) timer = setTimeout(load, 3000);
    }
    function visible() {
      if (!document.hidden) {
        clearTimeout(timer);
        load();
      }
    }
    load();
    document.addEventListener('visibilitychange', visible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [api, id, roleName, refresh]);

  useEffect(() => {
    let cancelled = false;
    let url = '';
    setBlobUrl('');
    if (!file) return;
    async function loadFile() {
      try {
        const response = await api.request({
          url: 'docUnderstanding:downloadRequestArtifact',
          headers: { 'X-DU-Role': roleName },
          params: { artifactId: file.artifactId },
          responseType: 'blob',
        });
        if (cancelled) return;
        url = URL.createObjectURL(new Blob([response.data], { type: file.mimeType }));
        setBlobUrl(url);
      } catch (cause) {
        if (!cancelled) message.error(t(errorMessage(cause)));
      }
    }
    loadFile();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, file, roleName, t]);

  async function cancel() {
    setBusy(true);
    try {
      await api.request({
        url: record?.requestKind === 'operation' ? 'docUnderstanding:cancelOperation' : 'docUnderstanding:cancelJob',
        headers,
        method: 'POST',
        params: { filterByTk: record?.requestKind === 'operation' ? record.operationId : id },
      });
      setRefresh((value) => value + 1);
      onChange?.();
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  async function submitReview() {
    if (!record?.operationId || !record.wait) return;
    setBusy(true);
    try {
      const values = schemaInput(record.wait.inputSchema, await form.validateFields());
      await api.request({
        url: 'docUnderstanding:resumeOperation',
        headers,
        method: 'POST',
        params: { filterByTk: record.operationId },
        data: { input: values, expectedStateVersion: reviewVersion?.stateVersion, waitId: reviewVersion?.waitId },
      });
      setReview(false);
      setRefresh((value) => value + 1);
      onChange?.();
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  if (!record) return error ? <Alert type="error" message={t(error)} /> : <Card loading />;
  const reviewSchema = record.wait?.inputSchema || {
    type: 'object',
    properties: {
      approved: { type: 'boolean', title: t('Decision') },
      note: { type: 'string', title: t('Reviewer Note') },
    },
    required: ['approved'],
  };
  const result = (
    <Row gutter={[16, 16]}>
      <Col xs={24} xl={12}>
        <Card title={t('Input documents')}>
          <Select
            style={{ width: '100%', marginBottom: 12 }}
            disabled={!record.allowedActions?.includes('download')}
            aria-label={t('Select document')}
            placeholder={t('Select document')}
            value={file?.artifactId}
            onChange={(value) => setFile(record.documents?.find((item) => item.artifactId === value))}
            options={record.documents?.map((item) => ({ value: item.artifactId, label: item.fileName }))}
          />
          {blobUrl && file && (
            <>
              <Typography.Link href={blobUrl} download={file.fileName}>
                {t('Download')}
              </Typography.Link>
              {file.mimeType === 'application/pdf' ? (
                <iframe title={file.fileName} src={blobUrl} style={{ width: '100%', height: '60vh', border: 0 }} />
              ) : /^image\/(png|jpeg|gif|webp)$/.test(file.mimeType) ? (
                <img src={blobUrl} alt={file.fileName} style={{ maxWidth: '100%' }} />
              ) : (
                <Alert type="info" message={t('Preview unavailable. Download the file to view it.')} />
              )}
            </>
          )}
          <Tabs
            items={[
              {
                key: 'effective',
                label: t('Effective input'),
                children: <PayloadView value={record.input} available={record.inputRecorded} />,
              },
              {
                key: 'submitted',
                label: t('Submitted input'),
                children: <PayloadView value={record.submittedInput} />,
              },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24} xl={12}>
        <Card title={t('Result')}>
          <PayloadView value={record.finalResult} />
        </Card>
      </Col>
    </Row>
  );
  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      {error && <Alert type="warning" message={t(error)} />}
      <Space wrap>
        <Tag>{t(record.rawState || record.status)}</Tag>
        <Tag>{record.runMode === 'test' ? t('Test run') : t('Production')}</Tag>
        {record.flowRevisionId && (
          <Tag>
            {t('Revision')} #{record.flowRevisionId}
          </Tag>
        )}
        <Typography.Text copyable>{record.operationId || `#${id}`}</Typography.Text>
        {record.executionId && (
          <a
            href={resolveWorkflowHref('execution', record.executionId, extractWorkflowRouteApp(ctx))}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Tag color="purple">{`${t('Workflow Execution')} #${record.executionId}`}</Tag>
          </a>
        )}
        {record.wait && record.allowedActions?.includes('resume') && (
          <Button
            type="primary"
            onClick={() => {
              form.resetFields();
              setReviewVersion({ waitId: record.wait.waitId, stateVersion: record.stateVersion });
              setReview(true);
            }}
          >
            {t('Review request')}
          </Button>
        )}
        {!TERMINAL_REQUEST_STATUSES.includes(record.status) && record.allowedActions?.includes('cancel') && (
          <Button
            danger
            loading={busy}
            onClick={() => Modal.confirm({ title: t('Cancel this operation?'), onOk: cancel })}
          >
            {t('Cancel request')}
          </Button>
        )}
        <Button onClick={() => setRefresh((value) => value + 1)}>{t('Refresh')}</Button>
      </Space>
      {record.error && <Alert type="error" message={record.error} />}
      <Tabs
        style={{ width: '100%' }}
        items={[
          { key: 'result', label: t('Documents and result'), children: result },
          {
            key: 'steps',
            label: t('Processing steps'),
            children: (
              <Tabs
                tabPosition="left"
                items={Object.entries(record.stepResults || {}).map(([key, value]) => ({
                  key,
                  label: key,
                  children: <PayloadView value={value} />,
                }))}
              />
            ),
          },
          {
            key: 'history',
            label: t('History'),
            children: (
              <Timeline
                items={(record.timeline || []).map((event) => ({
                  children: (
                    <>
                      <Typography.Text>
                        {event.at} | {event.message}
                      </Typography.Text>
                      {event.durationMs !== undefined && <Tag>{event.durationMs} ms</Tag>}
                    </>
                  ),
                }))}
              />
            ),
          },
          {
            key: 'technical',
            label: t('Technical details'),
            children: (
              <PayloadView
                value={{
                  operationId: record.operationId,
                  executionId: record.executionId,
                  correlationId: record.correlationId,
                  usage: record.usage,
                }}
              />
            ),
          },
        ]}
      />
      <Modal
        title={t('Review request')}
        open={review}
        onCancel={() => setReview(false)}
        onOk={submitReview}
        confirmLoading={busy}
        okText={t('Submit Decision')}
        destroyOnClose
      >
        <Alert
          type="info"
          message={record.wait?.prompt || t('Review the documents before deciding')}
          style={{ marginBottom: 16 }}
        />
        <Form form={form} layout="vertical">
          <SchemaFields schema={reviewSchema} />
        </Form>
      </Modal>
    </Space>
  );
}
