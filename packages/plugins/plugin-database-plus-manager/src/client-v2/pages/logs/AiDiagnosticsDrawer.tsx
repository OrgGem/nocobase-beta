// SPDX-License-Identifier: Apache-2.0

import { RobotOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Form,
  Input,
  List,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useEffect, useState } from 'react';
import {
  deleteAiRecord,
  fetchAiHistory,
  fetchAiMetadata,
  runAiAnalyze,
  type AIAnalyzeResult,
  type AIMetaResponse,
  type AIRecordHistoryItem,
} from '../../api/logs';
import { useT } from '../../locale';

const { Paragraph, Text } = Typography;

function renderInlineFormatted(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={idx} style={{ padding: '1px 4px', borderRadius: 3, background: 'rgba(0,0,0,0.06)' }}>
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderMarkdownReport(markdown: string): React.ReactNode {
  const blocks = markdown.split(/```(?:[a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g);
  return blocks.map((segment, blockIdx) => {
    if (blockIdx % 2 === 1) {
      return (
        <pre
          key={blockIdx}
          style={{
            background: '#141414',
            color: '#d9f7be',
            padding: 10,
            borderRadius: 6,
            overflowX: 'auto',
            fontSize: 12,
            margin: '6px 0',
          }}
        >
          <code>{segment.trim()}</code>
        </pre>
      );
    }
    return segment.split(/\r?\n/).map((line, lineIdx) => {
      const trimmed = line.trim();
      const key = `${blockIdx}-${lineIdx}`;
      if (!trimmed) return <div key={key} style={{ height: 6 }} />;
      if (trimmed.startsWith('#### ')) {
        return (
          <div key={key} style={{ fontWeight: 600, fontSize: 14, marginTop: 8 }}>
            {renderInlineFormatted(trimmed.slice(5))}
          </div>
        );
      }
      if (trimmed.startsWith('### ') || trimmed.startsWith('## ')) {
        const headingText = trimmed.replace(/^#{2,3}\s+/, '');
        return (
          <div key={key} style={{ fontWeight: 700, fontSize: 15, marginTop: 10, marginBottom: 4 }}>
            {renderInlineFormatted(headingText)}
          </div>
        );
      }
      if (/^[-*]\s+/.test(trimmed)) {
        return (
          <div key={key} style={{ paddingLeft: 14, lineHeight: 1.65 }}>
            • {renderInlineFormatted(trimmed.replace(/^[-*]\s+/, ''))}
          </div>
        );
      }
      return (
        <div key={key} style={{ lineHeight: 1.65 }}>
          {renderInlineFormatted(line)}
        </div>
      );
    });
  });
}

export interface DiagnosticsSeed {
  logText: string;
  dataSource?: string;
  collectionName?: string;
  recordType?: 'error' | 'slow_sql' | 'audit' | 'trace';
  reqId?: string;
}

interface AiDiagnosticsDrawerProps {
  open: boolean;
  onClose: () => void;
  defaultDataSource: string;
  seed?: DiagnosticsSeed;
}

export default function AiDiagnosticsDrawer({ open, onClose, defaultDataSource, seed }: AiDiagnosticsDrawerProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [logText, setLogText] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [recordType, setRecordType] = useState<'error' | 'slow_sql' | 'audit' | 'trace'>('error');
  const [reqId, setReqId] = useState('');
  const [sanitize, setSanitize] = useState(true);
  const [forceHeuristic, setForceHeuristic] = useState(false);
  const [employeeName, setEmployeeName] = useState('dpm-db-log-expert');
  const [llmService, setLlmService] = useState<string>();
  const [model, setModel] = useState<string>();

  const [meta, setMeta] = useState<AIMetaResponse>({ employees: [], llmServices: [] });
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<AIAnalyzeResult>();
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<AIRecordHistoryItem[]>([]);

  const targetDataSource = seed?.dataSource || defaultDataSource;

  useEffect(() => {
    if (!open) return;
    if (seed) {
      setLogText(seed.logText || '');
      setCollectionName(seed.collectionName || '');
      setRecordType(seed.recordType || 'error');
      setReqId(seed.reqId || '');
    }

    async function loadMetaAndHistory() {
      try {
        const [metaRes, histRes] = await Promise.all([fetchAiMetadata(api), fetchAiHistory(api, targetDataSource, 20)]);
        setMeta(metaRes);
        setHistory(histRes);
        setLlmService((prev) => {
          if (prev || metaRes.llmServices.length === 0) return prev;
          setModel(metaRes.llmServices[0].models[0]);
          return metaRes.llmServices[0].llmService;
        });
      } catch {
        // Ignore optional AI metadata load failure
      }
    }

    loadMetaAndHistory();
  }, [open, seed, api, targetDataSource]);

  const selectedServiceObj = meta.llmServices.find((s) => s.llmService === llmService);

  async function handleAnalyze() {
    if (!logText.trim()) return;
    setAnalyzing(true);
    setError(undefined);
    try {
      const res = await runAiAnalyze(api, {
        logText,
        dataSource: targetDataSource,
        collectionName: collectionName || undefined,
        recordType,
        reqId: reqId || undefined,
        employeeName,
        llmSelection: llmService ? { llmService, model } : undefined,
        sanitize,
        forceHeuristic,
      });
      setResult(res);
      const refreshedHistory = await fetchAiHistory(api, targetDataSource, 20);
      setHistory(refreshedHistory);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleDeleteHistory(id: number | string) {
    try {
      await deleteAiRecord(api, id);
      setHistory((prev) => prev.filter((item) => item.id !== id));
      message.success(t('Record deleted'));
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={680}
      title={
        <Space>
          <RobotOutlined />
          <span>{t('AI Diagnostics & SQL Advisor')}</span>
          <Tag color="blue">{targetDataSource}</Tag>
        </Space>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Card size="small" title={t('Diagnostic context')}>
          <Form layout="vertical">
            <Space wrap size="middle">
              <Form.Item label={t('AI Expert')} htmlFor="dpm-ai-employee" style={{ minWidth: 220, marginBottom: 8 }}>
                <Select
                  id="dpm-ai-employee"
                  value={employeeName}
                  onChange={setEmployeeName}
                  options={
                    meta.employees.length > 0
                      ? meta.employees.map((e) => ({ value: e.name, label: e.title }))
                      : [{ value: 'dpm-db-log-expert', label: 'Database & Runtime Diagnostics Expert' }]
                  }
                />
              </Form.Item>

              {meta.llmServices.length > 0 ? (
                <>
                  <Form.Item
                    label={t('LLM service')}
                    htmlFor="dpm-ai-service"
                    style={{ minWidth: 180, marginBottom: 8 }}
                  >
                    <Select
                      id="dpm-ai-service"
                      allowClear
                      value={llmService}
                      onChange={(val: string | undefined) => {
                        setLlmService(val);
                        const svc = meta.llmServices.find((item) => item.llmService === val);
                        setModel(svc?.models[0]);
                      }}
                      options={meta.llmServices.map((s) => ({ value: s.llmService, label: s.title }))}
                    />
                  </Form.Item>

                  <Form.Item label={t('Model')} htmlFor="dpm-ai-model" style={{ minWidth: 160, marginBottom: 8 }}>
                    <Select
                      id="dpm-ai-model"
                      allowClear
                      value={model}
                      onChange={setModel}
                      options={(selectedServiceObj?.models || []).map((m) => ({ value: m, label: m }))}
                    />
                  </Form.Item>
                </>
              ) : null}
            </Space>

            <Space wrap size="middle" style={{ marginBottom: 8 }}>
              <Form.Item label={t('Target collection / table')} htmlFor="dpm-ai-col" style={{ marginBottom: 0 }}>
                <Input
                  id="dpm-ai-col"
                  style={{ width: 200 }}
                  value={collectionName}
                  onChange={(e) => setCollectionName(e.target.value)}
                  placeholder="orders"
                />
              </Form.Item>

              <Form.Item label={t('Sanitize PII & tokens')} htmlFor="dpm-ai-sanitize" style={{ marginBottom: 0 }}>
                <Switch id="dpm-ai-sanitize" checked={sanitize} onChange={setSanitize} />
              </Form.Item>

              <Form.Item label={t('Built-in rule engine only')} htmlFor="dpm-ai-heuristic" style={{ marginBottom: 0 }}>
                <Switch id="dpm-ai-heuristic" checked={forceHeuristic} onChange={setForceHeuristic} />
              </Form.Item>
            </Space>

            <Form.Item label={t('Log / SQL snippet')} htmlFor="dpm-ai-input" style={{ marginBottom: 12 }}>
              <Input.TextArea
                id="dpm-ai-input"
                rows={5}
                value={logText}
                onChange={(e) => setLogText(e.target.value)}
                placeholder={t('Paste error stack trace or slow SQL query...')}
              />
            </Form.Item>

            <Button
              type="primary"
              htmlType="button"
              icon={<RobotOutlined />}
              loading={analyzing}
              disabled={!logText.trim()}
              onClick={handleAnalyze}
            >
              {t('Run diagnosis')}
            </Button>
          </Form>
        </Card>

        {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

        {result ? (
          <Card
            size="small"
            title={t('Diagnosis report')}
            extra={
              <Space size="small" wrap>
                <Tag color={result.engine === 'llm' ? 'purple' : 'geekblue'}>
                  {result.engine === 'llm' ? `LLM (${result.model || result.llmService})` : t('Built-in rule engine')}
                </Tag>
                {result.schemaAttached ? <Tag color="green">{t('Schema & Indexes attached')}</Tag> : null}
                {result.maskedCount > 0 ? <Tag color="orange">{`${t('Masked')}: ${result.maskedCount}`}</Tag> : null}
                <Tag>{`${result.durationMs} ms`}</Tag>
              </Space>
            }
          >
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              {result.reasoningContent ? (
                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'reasoning',
                      label: t('Reasoning trace'),
                      children: (
                        <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }}>{result.reasoningContent}</pre>
                      ),
                    },
                  ]}
                />
              ) : null}
              <div
                style={{
                  wordBreak: 'break-word',
                  padding: 12,
                  borderRadius: 6,
                  background: 'rgba(0, 0, 0, 0.03)',
                }}
              >
                {renderMarkdownReport(result.analysisReport)}
              </div>
            </Space>
          </Card>
        ) : null}

        <Card size="small" title={t('Diagnosis history')}>
          {history.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No diagnosis history yet')} />
          ) : (
            <List
              size="small"
              dataSource={history}
              renderItem={(item) => (
                <List.Item
                  actions={[
                    <Button
                      key="view"
                      type="link"
                      size="small"
                      htmlType="button"
                      onClick={() =>
                        setResult({
                          id: item.id,
                          success: true,
                          analyzerName: item.analyzerName || 'AI',
                          analysisReport: item.analysisReport || '',
                          reasoningContent: item.reasoningContent,
                          durationMs: item.durationMs || 0,
                          engine: item.engine === 'llm' ? 'llm' : 'heuristic',
                          llmService: item.llmService,
                          model: item.model,
                          maskedCount: 0,
                          maskedTypes: [],
                          schemaAttached: Boolean(item.collectionName),
                        })
                      }
                    >
                      {t('View')}
                    </Button>,
                    <Popconfirm
                      key="del"
                      title={t('Delete this record?')}
                      onConfirm={() => handleDeleteHistory(item.id)}
                    >
                      <Button type="link" danger size="small" htmlType="button">
                        {t('Delete')}
                      </Button>
                    </Popconfirm>,
                  ]}
                >
                  <List.Item.Meta
                    title={
                      <Space size="small" wrap>
                        <Tag>{item.dataSourceKey || 'main'}</Tag>
                        <Tag color={item.engine === 'llm' ? 'purple' : 'default'}>{item.engine || 'heuristic'}</Tag>
                        {item.collectionName ? <Tag color="cyan">{item.collectionName}</Tag> : null}
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {item.createdAt ? new Date(item.createdAt).toLocaleString() : ''}
                        </Text>
                      </Space>
                    }
                    description={
                      <Paragraph ellipsis={{ rows: 1 }} style={{ margin: 0 }}>
                        {item.inputSummary || ''}
                      </Paragraph>
                    }
                  />
                </List.Item>
              )}
            />
          )}
        </Card>
      </Space>
    </Drawer>
  );
}
