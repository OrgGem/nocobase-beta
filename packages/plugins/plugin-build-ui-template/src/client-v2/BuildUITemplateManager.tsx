// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@nocobase/client-v2';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  List,
  Modal,
  Progress,
  Radio,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  SyncOutlined,
} from '@ant-design/icons';

const { Title, Paragraph, Text } = Typography;

const I18N_NAMESPACES = ['plugin-build-ui-template', 'build-ui-template', 'client'] as const;
const POLL_INTERVAL_MS = 3000;
const TEMPLATE_EXPR_PATTERN =
  /^\{\{\s*t\(\s*(['"])((?:\\.|(?!\1).)+)\1(?:\s*,\s*\{[^}]*ns\s*:\s*(['"])([^'"]+)\3[^}]*\})?\s*\)\s*\}\}$/;

const BLOCKED_COLLECTION_NAMES = new Set([
  'aiBuildUiTemplateSpaces',
  'aiBuildUiTemplateRuns',
  'aiBuildGuideSpaces',
  'aiBuildGuidePages',
  'aiBuildGuideRuns',
  'aiBuildGuideRunSteps',
  'aiBuildGuideRunArtifacts',
  'aiVisualizationBuilds',
  'aiVisualizationBuildSettings',
  'flowModels',
  'flowModelTemplates',
  'flowModelTemplateUsages',
  'flowModelTreePath',
  'uiSchemas',
  'uiSchemaTemplates',
  'uiSchemaTreePath',
  'applicationPlugins',
  'migrations',
]);

const BLOCKED_COLLECTION_PREFIXES = ['aiBuildUiTemplate', 'aiBuildGuide', 'flowModel', 'uiSchema'];

export interface TemplateSpaceRecord {
  id: string;
  title?: string;
  llmService?: string;
  model?: string;
  systemPrompt?: string;
  promptRequirements?: string;
  type?: 'block' | 'popup';
  targetCollection?: string;
  status?: string;
  buildPhase?: string;
  workflowId?: number | string | null;
  executionId?: number | string | null;
  templateUid?: string;
  buildLog?: string;
}

export interface CollectionRecord {
  name: string;
  title?: string;
  hidden?: boolean;
  dataCategory?: string;
  category?: string;
}

interface LLMServiceRecord {
  name: string;
  title?: string;
}

interface LLMModelRecord {
  id?: string;
  name?: string;
}

interface SpaceFormValues {
  title: string;
  llmService: string;
  model: string;
  type: 'block' | 'popup';
  targetCollection?: string;
  promptRequirements: string;
  systemPrompt?: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrapResponseArray<T>(response: unknown): T[] {
  if (Array.isArray(response)) {
    return response as T[];
  }
  if (!isObjectRecord(response)) {
    return [];
  }
  const outer = response.data;
  if (Array.isArray(outer)) {
    return outer as T[];
  }
  if (isObjectRecord(outer)) {
    if (Array.isArray(outer.data)) {
      return outer.data as T[];
    }
    if (Array.isArray(outer.rows)) {
      return outer.rows as T[];
    }
  }
  return [];
}

export function isSelectableCollection(col: unknown): col is CollectionRecord {
  if (!isObjectRecord(col) || typeof col.name !== 'string') {
    return false;
  }
  const name = col.name.trim();
  if (!name || BLOCKED_COLLECTION_NAMES.has(name)) {
    return false;
  }
  if (BLOCKED_COLLECTION_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    return false;
  }
  if (col.hidden === true || col.dataCategory === 'system') {
    return false;
  }
  return true;
}

export function resolveCollectionTitle(
  rawTitle: string | undefined,
  app: unknown,
  translate?: (key: string, options?: Record<string, unknown>) => string,
): string {
  const trimmed = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (!trimmed) {
    return '';
  }

  if (isObjectRecord(app) && isObjectRecord(app.flowEngine) && isObjectRecord(app.flowEngine.context)) {
    const contextTranslate = app.flowEngine.context.t;
    if (typeof contextTranslate === 'function') {
      const compiled = String(contextTranslate.call(app.flowEngine.context, trimmed)).trim();
      if (compiled && !compiled.startsWith('{{')) {
        return compiled;
      }
    }
  }

  const match = TEMPLATE_EXPR_PATTERN.exec(trimmed);
  if (!match) {
    return trimmed;
  }

  const rawKey = match[2].replace(/\\(['"])/g, '$1');
  const explicitNs = match[4];
  if (typeof translate === 'function') {
    const namespaces = explicitNs ? [explicitNs, 'core', 'client'] : ['core', 'client'];
    const translated = translate(rawKey, { ns: namespaces });
    if (typeof translated === 'string' && translated.trim()) {
      return translated.trim();
    }
  }
  return rawKey;
}

export function resolveTemplateLibraryRoutePath(
  app: unknown,
  templateType?: string,
): { routePath: string; href: string } {
  const settingName = templateType === 'popup' ? 'ui-templates.popup' : 'ui-templates.block';
  const fallbackPath = `/admin/settings/ui-templates/${templateType === 'popup' ? 'popup' : 'block'}`;
  const appObj = isObjectRecord(app) ? app : {};
  const settingsManager = isObjectRecord(appObj.pluginSettingsManager) ? appObj.pluginSettingsManager : {};
  const getRoutePath = settingsManager.getRoutePath;
  const routePath =
    typeof getRoutePath === 'function' ? String(getRoutePath.call(settingsManager, settingName)) : fallbackPath;
  const getRouteUrl = appObj.getRouteUrl;
  const href = typeof getRouteUrl === 'function' ? String(getRouteUrl.call(appObj, routePath)) : routePath;
  return { routePath, href };
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (isObjectRecord(err)) {
    const response = isObjectRecord(err.response) ? err.response : undefined;
    const data = response && isObjectRecord(response.data) ? response.data : undefined;
    const errors = data && Array.isArray(data.errors) ? data.errors : undefined;
    if (errors && errors.length > 0 && isObjectRecord(errors[0]) && typeof errors[0].message === 'string') {
      return errors[0].message;
    }
    if (typeof err.message === 'string' && err.message.trim()) {
      return err.message;
    }
  }
  return fallback;
}

export const BuildUITemplateManager: React.FC<{ embedded?: boolean }> = ({ embedded } = {}) => {
  const app = useApp();
  const api = app.apiClient;
  const { t } = useTranslation(I18N_NAMESPACES);
  const { message, modal } = App.useApp();

  const [spaces, setSpaces] = useState<TemplateSpaceRecord[]>([]);
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [services, setServices] = useState<LLMServiceRecord[]>([]);
  const [models, setModels] = useState<LLMModelRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingSpace, setEditingSpace] = useState<TemplateSpaceRecord | null>(null);
  const fetchInFlight = useRef(false);
  const initialLoadDone = useRef(false);

  const [form] = Form.useForm<SpaceFormValues>();
  const selectedService = Form.useWatch('llmService', form);

  const fetchSpaces = useCallback(
    async (showLoading = false): Promise<boolean> => {
      if (fetchInFlight.current) {
        return false;
      }
      fetchInFlight.current = true;
      if (showLoading) {
        setLoading(true);
      }
      try {
        const res: unknown = await api.resource('aiBuildUiTemplateSpaces').list({
          sort: ['-createdAt'],
          paginate: false,
        });
        setSpaces(unwrapResponseArray<TemplateSpaceRecord>(res));
        return true;
      } catch {
        if (showLoading) {
          message.error(t('Failed to load UI generation spaces'));
        }
        return false;
      } finally {
        fetchInFlight.current = false;
        if (showLoading) {
          setLoading(false);
        }
      }
    },
    [api, message, t],
  );

  const fetchCollections = useCallback(async () => {
    try {
      const res: unknown = await api.resource('collections').list({
        paginate: false,
      });
      const rows = unwrapResponseArray<unknown>(res).filter(isSelectableCollection);
      setCollections(rows);
    } catch {
      setCollections([]);
    }
  }, [api]);

  const fetchServices = useCallback(async () => {
    try {
      const res: unknown = await api.resource('ai').listLLMServices();
      setServices(unwrapResponseArray<LLMServiceRecord>(res));
    } catch {
      setServices([]);
    }
  }, [api]);

  useEffect(() => {
    if (initialLoadDone.current) {
      return;
    }
    initialLoadDone.current = true;
    fetchSpaces(true);
    fetchCollections();
    fetchServices();
  }, [fetchSpaces, fetchCollections, fetchServices]);

  useEffect(() => {
    if (!selectedService) {
      setModels([]);
      return;
    }
    let cancelled = false;
    api
      .resource('ai')
      .listModels({ llmService: selectedService })
      .then((res: unknown) => {
        if (!cancelled) {
          setModels(unwrapResponseArray<LLMModelRecord>(res));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setModels([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedService, api]);

  const hasActiveBuild = spaces.some((space) => space.status === 'building');

  useEffect(() => {
    if (!hasActiveBuild) {
      return undefined;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      await fetchSpaces(false);
      if (disposed) {
        return;
      }
      timer = setTimeout(() => {
        poll();
      }, POLL_INTERVAL_MS);
    };

    timer = setTimeout(() => {
      poll();
    }, POLL_INTERVAL_MS);

    return () => {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [hasActiveBuild, fetchSpaces]);

  const openModal = (space?: TemplateSpaceRecord) => {
    if (space) {
      setEditingSpace(space);
      form.setFieldsValue({
        title: space.title || '',
        llmService: space.llmService || '',
        model: space.model || '',
        systemPrompt: space.systemPrompt,
        promptRequirements: space.promptRequirements || '',
        type: space.type === 'popup' ? 'popup' : 'block',
        targetCollection: space.targetCollection,
      });
    } else {
      setEditingSpace(null);
      form.resetFields();
      form.setFieldsValue({
        type: 'block',
      });
    }
    setModalVisible(true);
  };

  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (editingSpace) {
        await api.resource('aiBuildUiTemplateSpaces').update({
          filterByTk: editingSpace.id,
          values,
        });
        message.success(t('Space updated successfully'));
      } else {
        await api.resource('aiBuildUiTemplateSpaces').create({
          values,
        });
        message.success(t('Space created successfully'));
      }
      setModalVisible(false);
      await fetchSpaces(false);
    } catch (err: unknown) {
      if (isObjectRecord(err) && Array.isArray(err.errorFields)) {
        return;
      }
      message.error(extractErrorMessage(err, t('Failed to save space settings')));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (id: string) => {
    modal.confirm({
      title: t('Are you sure you want to delete this generation space?'),
      icon: <ExclamationCircleOutlined />,
      okType: 'danger',
      onOk: async () => {
        try {
          await api.resource('aiBuildUiTemplateSpaces').destroy({
            filterByTk: id,
          });
          message.success(t('Space deleted'));
          await fetchSpaces(false);
        } catch (err: unknown) {
          message.error(extractErrorMessage(err, t('Failed to delete space')));
        }
      },
    });
  };

  const handleBuild = async (id: string) => {
    try {
      await api.resource('aiBuildUiTemplateSpaces').build({
        filterByTk: id,
      });
      message.success(t('UI Template generation task started successfully!'));
      await fetchSpaces(false);
    } catch (err: unknown) {
      message.error(extractErrorMessage(err, t('Failed to trigger build')));
    }
  };

  const handleOpenTemplateLibrary = (templateType?: string) => {
    const { routePath, href } = resolveTemplateLibraryRoutePath(app, templateType);
    const router = (app as unknown as { router?: { navigate?: (to: string) => unknown } }).router;
    if (typeof router?.navigate === 'function') {
      router.navigate(routePath);
      return;
    }
    window.location.assign(href);
  };

  const handleOpenExecution = (executionId?: number | string | null) => {
    if (executionId == null) return;
    const routePath = `/admin/settings/workflow/executions/${encodeURIComponent(String(executionId))}`;
    const router = (app as unknown as { router?: { navigate?: (to: string) => void } })?.router;
    if (typeof router?.navigate === 'function') {
      router.navigate(routePath);
      return;
    }
    window.location.assign(routePath);
  };

  const renderStatusTag = (status?: string, phase?: string) => {
    if (status === 'completed') {
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {t('Completed')}
        </Tag>
      );
    }
    if (status === 'error') {
      return (
        <Tag color="error" icon={<ExclamationCircleOutlined />}>
          {t('Failed')}
        </Tag>
      );
    }
    if (status === 'building') {
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          {`${t('Generating')} (${phase || 'queued'})`}
        </Tag>
      );
    }
    return <Tag color="default">{t('Draft')}</Tag>;
  };

  const getPhaseProgress = (phase?: string) => {
    switch (phase) {
      case 'queued':
        return 10;
      case 'running':
      case 'preparing':
        return 25;
      case 'generating':
        return 60;
      case 'saving':
        return 90;
      case 'completed':
        return 100;
      default:
        return 0;
    }
  };

  return (
    <section
      aria-label={t('AI UI Template Builder')}
      style={embedded ? undefined : { padding: '24px', maxWidth: '1200px', margin: '0 auto' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          {!embedded && <Title level={2}>{t('AI UI Template Builder')}</Title>}
          {!embedded && (
            <Paragraph type="secondary">
              {t(
                'Generate reusable NocoBase v2 Block and Popup templates with AI and save them directly to UI Templates.',
              )}
            </Paragraph>
          )}
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openModal()}>
          {t('New Generation Space')}
        </Button>
      </div>

      <List
        loading={loading && spaces.length === 0}
        dataSource={spaces}
        renderItem={(space) => {
          const isBuilding = space.status === 'building';
          return (
            <Card
              key={space.id}
              style={{ marginBottom: '20px', borderRadius: '12px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}
              actions={[
                <Button
                  key="generate"
                  type="link"
                  icon={<PlayCircleOutlined />}
                  onClick={() => handleBuild(space.id)}
                  disabled={isBuilding}
                >
                  {t('Generate')}
                </Button>,
                <Button key="edit" type="link" onClick={() => openModal(space)} disabled={isBuilding}>
                  {t('Edit Settings')}
                </Button>,
                <Button
                  key="delete"
                  type="link"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => handleDelete(space.id)}
                  disabled={isBuilding}
                >
                  {t('Delete')}
                </Button>,
              ]}
            >
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: '16px' }}
              >
                <div>
                  <Space align="baseline">
                    <Title level={4} style={{ margin: 0 }}>
                      {space.title}
                    </Title>
                    {renderStatusTag(space.status, space.buildPhase)}
                  </Space>
                  <div style={{ marginTop: '8px' }}>
                    <Tag color="blue">{space.type === 'popup' ? t('Popup Template') : t('Block Template')}</Tag>
                    {space.targetCollection && (
                      <Tag color="purple">{`${t('Collection')}: ${space.targetCollection}`}</Tag>
                    )}
                    <Tag color="cyan">{`${t('LLM')}: ${space.llmService || '-'} (${space.model || '-'})`}</Tag>
                    {space.executionId != null && (
                      <Tag
                        color="geekblue"
                        role="link"
                        tabIndex={0}
                        style={{ cursor: 'pointer' }}
                        onClick={() => handleOpenExecution(space.executionId)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleOpenExecution(space.executionId);
                          }
                        }}
                      >
                        {`${t('Workflow Execution')}: #${space.executionId}`}
                      </Tag>
                    )}
                  </div>
                </div>

                {space.templateUid && (
                  <Button
                    type="primary"
                    ghost
                    icon={<ArrowRightOutlined />}
                    onClick={() => handleOpenTemplateLibrary(space.type)}
                  >
                    {t('View Template Library')}
                  </Button>
                )}
              </div>

              <Paragraph
                style={{ background: '#f5f5f5', padding: '12px', borderRadius: '8px', borderLeft: '4px solid #1890ff' }}
              >
                <Text strong>{`${t('User Requirements')}: `}</Text>
                {space.promptRequirements || t('No specific requirements typed.')}
              </Paragraph>

              {isBuilding && (
                <div
                  role="status"
                  aria-live="polite"
                  style={{ marginTop: '16px', background: '#fafafa', padding: '16px', borderRadius: '8px' }}
                >
                  <Text type="secondary">{`${t('Build progress')}: `}</Text>
                  <Progress percent={getPhaseProgress(space.buildPhase)} status="active" strokeColor="#1890ff" />
                  <div style={{ marginTop: '8px', fontFamily: 'monospace', color: '#666' }}>
                    <Spin size="small" style={{ marginRight: '8px' }} />
                    {space.buildLog || t('AI is initiating task...')}
                  </div>
                </div>
              )}

              {space.status === 'completed' && space.buildLog && (
                <Alert
                  message={t('Build Complete')}
                  description={space.buildLog}
                  type="success"
                  showIcon
                  style={{ marginTop: '12px' }}
                />
              )}

              {space.status === 'error' && space.buildLog && (
                <Alert
                  message={t('Generation Failed')}
                  description={space.buildLog}
                  type="error"
                  showIcon
                  style={{ marginTop: '12px' }}
                />
              )}
            </Card>
          );
        }}
      />

      <Modal
        title={editingSpace ? t('Edit Generation Settings') : t('New UI Generation Space')}
        open={modalVisible}
        onOk={handleSave}
        confirmLoading={saving}
        onCancel={() => setModalVisible(false)}
        width={720}
        destroyOnClose
      >
        <Form form={form} layout="vertical" style={{ marginTop: '16px' }}>
          <Form.Item
            name="title"
            label={<Text strong>{t('Space Name')}</Text>}
            rules={[{ required: true, message: t('Please enter a space name') }]}
          >
            <Input placeholder={t('e.g. Sales KPI Overview, Customer Contact Form')} />
          </Form.Item>

          <Space size="large" style={{ display: 'flex', width: '100%' }}>
            <Form.Item
              name="llmService"
              label={<Text strong>{t('AI Service')}</Text>}
              rules={[{ required: true, message: t('Please select an LLM Service') }]}
              style={{ flex: 1, minWidth: '300px' }}
            >
              <Select
                placeholder={t('Select Service')}
                onChange={() => form.setFieldValue('model', undefined as unknown as string)}
                options={services.map((s) => ({
                  label: s.title || s.name,
                  value: s.name,
                }))}
              />
            </Form.Item>

            <Form.Item
              name="model"
              label={<Text strong>{t('Model')}</Text>}
              rules={[{ required: true, message: t('Please select an LLM Model') }]}
              style={{ flex: 1, minWidth: '300px' }}
            >
              <Select
                placeholder={t('Select Model')}
                disabled={!selectedService}
                options={models
                  .map((m) => m.id || m.name)
                  .filter((val): val is string => typeof val === 'string' && val.length > 0)
                  .map((val) => ({ label: val, value: val }))}
              />
            </Form.Item>
          </Space>

          <Space size="large" style={{ display: 'flex', width: '100%' }}>
            <Form.Item
              name="type"
              label={<Text strong>{t('Template Type')}</Text>}
              rules={[{ required: true }]}
              style={{ flex: 1 }}
            >
              <Radio.Group>
                <Radio.Button value="block">{t('Block (V2)')}</Radio.Button>
                <Radio.Button value="popup">{t('Popup (V2)')}</Radio.Button>
              </Radio.Group>
            </Form.Item>

            <Form.Item
              name="targetCollection"
              label={<Text strong>{t('Bind Database Collection')}</Text>}
              style={{ flex: 1, minWidth: '300px' }}
            >
              <Select
                placeholder={t('Select target collection (optional)')}
                allowClear
                showSearch
                optionFilterProp="label"
                options={collections.map((c) => {
                  const resolvedTitle = resolveCollectionTitle(
                    c.title,
                    app,
                    t as unknown as (key: string, options?: Record<string, unknown>) => string,
                  );
                  return {
                    label: resolvedTitle ? `${resolvedTitle} (${c.name})` : c.name,
                    value: c.name,
                  };
                })}
              />
            </Form.Item>
          </Space>

          <Form.Item
            name="promptRequirements"
            label={<Text strong>{t('UI Requirements & Features Description')}</Text>}
            rules={[{ required: true, message: t('Please describe the layout you need AI to generate') }]}
          >
            <Input.TextArea
              rows={4}
              placeholder={t('Describe the block type, fields, layout columns, and actions you want to generate.')}
            />
          </Form.Item>

          <Form.Item name="systemPrompt" label={<Text strong>{t('Advanced System Prompt Override (Optional)')}</Text>}>
            <Input.TextArea
              rows={3}
              placeholder={t(
                'Override the default system prompt to customize how the LLM structures the template blueprint.',
              )}
            />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
};
