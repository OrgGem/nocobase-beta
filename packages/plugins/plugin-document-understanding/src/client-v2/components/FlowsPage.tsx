// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Col,
  Collapse,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import type { EndpointDef, PipelineDef, PipelineStepDef } from '../types';
import { errorMessage, unwrapData } from '../types';
import type { FlowDraft, FlowRevision } from '../../shared/workspace';
import { isObject } from '../../shared/workspace';
import { useT } from '../locale';
import { RequestComposer } from './RequestComposer';
import { RequestInspector } from './RequestInspector';
import { JsonObjectEditor, PayloadView } from './WorkspaceFields';
import { RolePolicyEditor } from './RolePermissionsTab';

function MappingFields({
  value,
  options,
  onChange,
}: {
  value: Record<string, unknown>;
  options: string[];
  onChange: (value: Record<string, unknown>) => void;
}) {
  const t = useT();
  const entries = Object.entries(value);
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {entries.map(([key, source], index) => (
        <Space key={index} align="start" style={{ display: 'flex' }}>
          <Input
            aria-label={t('Target field')}
            placeholder={t('Target field')}
            value={key}
            onChange={(event) =>
              onChange(
                Object.fromEntries(entries.map((entry, i) => (i === index ? [event.target.value, entry[1]] : entry))),
              )
            }
          />
          <AutoComplete
            style={{ width: 320 }}
            aria-label={t('Source field or fixed value')}
            value={typeof source === 'string' ? source : JSON.stringify(source)}
            status={
              typeof source === 'string' &&
              source.startsWith('$step[') &&
              !options.some((option) => option.startsWith(source.slice(0, source.indexOf(']') + 1)))
                ? 'error'
                : undefined
            }
            options={options.map((item) => ({ value: item }))}
            onChange={(next) => onChange({ ...value, [key]: next })}
            placeholder={t('Source field or fixed value')}
          />
          {typeof source === 'string' &&
            source.startsWith('$step[') &&
            !options.some((option) => option.startsWith(source.slice(0, source.indexOf(']') + 1))) && (
              <Typography.Text type="danger">{t('Mappings must reference an earlier step')}</Typography.Text>
            )}
          <Button
            danger
            aria-label={t('Remove field')}
            onClick={() => onChange(Object.fromEntries(entries.filter((_, i) => i !== index)))}
          >
            {t('Remove')}
          </Button>
        </Space>
      ))}
      <Button onClick={() => onChange({ ...value, [`field_${entries.length + 1}`]: '' })}>{t('Add field')}</Button>
      <JsonObjectEditor value={value} onChange={onChange} />
    </Space>
  );
}

function InputSchemaEditor({
  value,
  onChange,
}: {
  value?: Record<string, unknown> | null;
  onChange: (schema: Record<string, unknown>) => void;
}) {
  const t = useT();
  const properties = isObject(value?.properties) ? value.properties : {};
  const required = Array.isArray(value?.required) ? value.required : [];
  const update = (next: Record<string, unknown>, keys = required) =>
    onChange({ ...value, type: 'object', properties: next, required: keys });
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {Object.entries(properties).map(([key, raw], index) => {
        const spec = isObject(raw) ? raw : {};
        return (
          <Space key={index} wrap>
            <Input
              aria-label={t('Field name')}
              value={key}
              onChange={(event) =>
                update(
                  Object.fromEntries(
                    Object.entries(properties).map(([k, v]) => (k === key ? [event.target.value, v] : [k, v])),
                  ),
                  required.map((item) => (item === key ? event.target.value : item)),
                )
              }
            />
            <Input
              aria-label={t('Label')}
              placeholder={t('Label')}
              value={String(spec.title || '')}
              onChange={(event) => update({ ...properties, [key]: { ...spec, title: event.target.value } })}
            />
            <Select
              aria-label={t('Field type')}
              value={String(spec.type || 'string')}
              style={{ width: 120 }}
              options={['string', 'number', 'integer', 'boolean', 'object', 'array'].map((type) => ({
                value: type,
                label: t(type),
              }))}
              onChange={(type) => update({ ...properties, [key]: { ...spec, type } })}
            />
            <Switch
              checkedChildren={t('Required')}
              unCheckedChildren={t('Optional')}
              checked={required.includes(key)}
              onChange={(checked) =>
                update(properties, checked ? [...required, key] : required.filter((item) => item !== key))
              }
            />
            <Button
              danger
              onClick={() =>
                update(
                  Object.fromEntries(Object.entries(properties).filter(([k]) => k !== key)),
                  required.filter((item) => item !== key),
                )
              }
            >
              {t('Remove')}
            </Button>
          </Space>
        );
      })}
      <Button
        onClick={() => update({ ...properties, [`field_${Object.keys(properties).length + 1}`]: { type: 'string' } })}
      >
        {t('Add input field')}
      </Button>
      <JsonObjectEditor value={value || { type: 'object', properties: {} }} onChange={onChange} />
    </Space>
  );
}

export function FlowsPage({ roleName }: { roleName?: string }) {
  const { api } = useFlowContext();
  const t = useT();
  const [flows, setFlows] = useState<PipelineDef[]>([]);
  const [endpoints, setEndpoints] = useState<EndpointDef[]>([]);
  const [draft, setDraft] = useState<FlowDraft>();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testJob, setTestJob] = useState<number>();
  const [testPassed, setTestPassed] = useState(false);
  const [history, setHistory] = useState<FlowRevision[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const edits = useRef(0);
  const headers = roleName ? { 'X-DU-Role': roleName } : undefined;
  useEffect(() => {
    let disposed = false;
    async function load() {
      try {
        const [p, e] = await Promise.all([
          api.request({ url: 'docUnderstanding:listPipelines' }),
          api.request({ url: 'docUnderstanding:listEndpoints' }),
        ]);
        if (!disposed) {
          setFlows(unwrapData<PipelineDef[]>(p, []));
          setEndpoints(unwrapData<EndpointDef[]>(e, []));
        }
      } catch (cause) {
        if (!disposed) setError(errorMessage(cause));
      }
    }
    load();
    return () => {
      disposed = true;
    };
  }, [api, revision]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function open(id: number) {
    try {
      const res = await api.request({ url: 'docUnderstanding:getFlowDraft', params: { filterByTk: id } });
      setDraft(unwrapData<FlowDraft | undefined>(res, undefined));
      setStep(0);
      setDirty(false);
      setTestJob(undefined);
      setTestPassed(false);
      setError('');
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    }
  }
  async function create(template?: PipelineDef) {
    setBusy(true);
    try {
      if (template?.activeRevisionId) {
        const response = await api.request({
          url: 'docUnderstanding:getFlowRevision',
          params: { filterByTk: template.activeRevisionId },
        });
        template = unwrapData<FlowRevision | undefined>(response, undefined)?.definition || template;
      }
      const res = await api.request({
        url: 'docUnderstanding:createPipeline',
        method: 'POST',
        data: {
          name: `${template?.name || t('New flow')} ${new Date().toISOString()}`,
          enabled: false,
          description: template?.description,
          workflowType: template?.workflowType || 'custom-pipeline',
          inputSchema: template?.inputSchema,
          outputMapping: template?.outputMapping,
          steps: template?.steps.map(({ id, pipelineId, endpoint, ...item }) => item) || [],
        },
      });
      const created = unwrapData<PipelineDef | undefined>(res, undefined);
      if (created) {
        await api.request({
          url: 'docUnderstanding:saveFlowDraft',
          method: 'POST',
          params: { filterByTk: created.id },
          data: { version: 0, definition: { ...created, steps: created.steps || template?.steps || [] } },
        });
        await open(created.id);
      }
      setRevision((value) => value + 1);
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }
  function change(patch: Partial<PipelineDef>) {
    edits.current += 1;
    setDraft((prev) => (prev ? { ...prev, definition: { ...prev.definition, ...patch } } : prev));
    setDirty(true);
    setTestJob(undefined);
    setTestPassed(false);
  }
  const save = useCallback(
    async (quiet = false) => {
      if (!draft || busy) return false;
      const generation = edits.current;
      setBusy(true);
      try {
        const res = await api.request({
          url: 'docUnderstanding:saveFlowDraft',
          method: 'POST',
          params: { filterByTk: draft.pipelineId },
          data: { version: draft.version, definition: draft.definition },
        });
        const saved = unwrapData<FlowDraft>(res, draft);
        setDraft((latest) =>
          edits.current === generation ? saved : { ...saved, definition: latest?.definition || saved.definition },
        );
        setDirty(edits.current !== generation);
        setError('');
        if (!quiet) message.success(t('Draft saved'));
        return edits.current === generation;
      } catch (cause) {
        setError(errorMessage(cause));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api, busy, draft, t],
  );

  useEffect(() => {
    if (!draft || !dirty || busy || error) return;
    const timer = setTimeout(() => {
      save(true);
    }, 1200);
    return () => clearTimeout(timer);
  }, [draft, dirty, busy, error, save]);
  async function activate() {
    if (!draft || !testJob) return;
    setBusy(true);
    try {
      await api.request({
        url: 'docUnderstanding:activateFlowRevision',
        headers,
        method: 'POST',
        params: { filterByTk: draft.pipelineId },
        data: { version: draft.version, activeRevisionId: draft.activeRevisionId, testJobId: testJob },
      });
      message.success(t('Flow activated'));
      setDraft(undefined);
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (busy) return;
    const leave = () => {
      setDraft(undefined);
      setRevision((value) => value + 1);
    };
    if (dirty) Modal.confirm({ title: t('Discard unsaved changes?'), onOk: leave });
    else leave();
  }
  async function navigate(next: number) {
    if (!draft || busy) return;
    if (next > step) {
      if (step === 0 && !draft.definition.name.trim()) {
        setError(t('Flow name is required'));
        return;
      }
      if (
        step === 2 &&
        (!draft.definition.steps.length || draft.definition.steps.some((item) => !item.name.trim() || !item.endpointId))
      ) {
        setError(t('Each step needs a name and an action'));
        return;
      }
      if (step === 4 && !testPassed) {
        setError(t('Run a successful test of this draft before activation'));
        return;
      }
      if (dirty && !(await save())) return;
    }
    setError('');
    setStep(next);
  }
  async function showHistory() {
    try {
      const response = await api.request({
        url: 'docUnderstanding:listFlowRevisions',
        params: { filterByTk: draft?.pipelineId },
      });
      setHistory(unwrapData<FlowRevision[]>(response, []));
      setHistoryOpen(true);
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    }
  }
  async function restore(id: number) {
    try {
      const response = await api.request({ url: 'docUnderstanding:getFlowRevision', params: { filterByTk: id } });
      const previous = unwrapData<FlowRevision | undefined>(response, undefined);
      if (previous && previous.pipelineId === draft?.pipelineId) {
        change(previous.definition);
        setStep(0);
        setHistoryOpen(false);
      }
    } catch (cause) {
      message.error(t(errorMessage(cause)));
    }
  }
  if (!draft)
    return (
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {error && <Alert type="error" message={t(error)} />}
        <Space>
          <Button type="primary" loading={busy} onClick={() => create()}>
            {t('Create flow')}
          </Button>
          <Select
            placeholder={t('Create from template')}
            style={{ width: 300 }}
            value={undefined}
            options={flows.map((flow) => ({ value: flow.id, label: flow.name }))}
            onChange={(id) => create(flows.find((flow) => flow.id === id))}
          />
        </Space>
        <Table<PipelineDef>
          rowKey="id"
          dataSource={flows}
          columns={[
            { title: t('Flow'), render: (_, row) => row.draftName || row.name },
            { title: t('Status'), render: (_, row) => <Tag>{row.enabled ? t('Active') : t('Paused')}</Tag> },
            {
              title: t('Revision'),
              dataIndex: 'activeRevisionId',
              render: (id: number | undefined, row) =>
                id ||
                (row.draftVersion !== undefined ? `${t('Draft')} ${row.draftVersion}` : t('Legacy configuration')),
            },
            {
              title: t('Action'),
              render: (_, row) => (
                <Space>
                  <Button onClick={() => open(row.id)}>{t('Edit draft')}</Button>
                  <Button
                    disabled={!row.enabled && !row.activeRevisionId && !row.steps?.length}
                    onClick={async () => {
                      try {
                        await api.request({
                          url: 'docUnderstanding:updatePipeline',
                          method: 'POST',
                          params: { filterByTk: row.id },
                          data: { enabled: !row.enabled },
                        });
                        setRevision((value) => value + 1);
                      } catch (cause) {
                        message.error(t(errorMessage(cause)));
                      }
                    }}
                  >
                    {row.enabled ? t('Pause') : t('Enable')}
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Space>
    );
  const definition = draft.definition;
  const steps = definition.steps || [];
  const inputOptions = Object.keys(
    isObject(definition.inputSchema?.properties) ? definition.inputSchema.properties : {},
  ).map((key) => `$input.${key}`);
  const sourceOptions = (before: number) => [
    ...inputOptions,
    ...steps.slice(0, before).flatMap((item) => {
      const endpoint = endpoints.find((entry) => entry.id === item.endpointId);
      const properties = isObject(endpoint?.responseSchema?.properties) ? endpoint.responseSchema.properties : {};
      return [
        `$step[${item.outputAlias}].response`,
        ...Object.keys(properties).map((key) => `$step[${item.outputAlias}].response.${key}`),
      ];
    }),
  ];
  const updateStep = (index: number, patch: Partial<PipelineStepDef>) =>
    change({ steps: steps.map((item, i) => (i === index ? { ...item, ...patch } : item)) });
  function move(index: number, direction: number) {
    const next = [...steps];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    change({ steps: next.map((item, i) => ({ ...item, stepOrder: i + 1 })) });
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, width: '100%' }}>
      <Space>
        <Button onClick={close}>{t('Back to flows')}</Button>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {definition.name}
        </Typography.Title>
        <Tag>{busy ? t('Saving') : dirty ? t('Unsaved changes') : t('Saved')}</Tag>
        <Button onClick={showHistory}>{t('Revision history')}</Button>
      </Space>
      <Steps
        current={step}
        onChange={navigate}
        items={['Purpose', 'Input', 'Processing steps', 'Output', 'Test flow', 'Activate'].map((title, index) => ({
          title: t(title),
          disabled: busy || index > step + 1,
        }))}
      />
      {error && (
        <Alert
          type="error"
          message={t(error)}
          action={
            <Button
              onClick={() =>
                Modal.confirm({
                  title: t('Reload the saved draft? Unsaved changes will be discarded.'),
                  onOk: () => open(draft.pipelineId),
                })
              }
            >
              {t('Reload draft')}
            </Button>
          }
        />
      )}
      {step === 0 && (
        <Form layout="vertical">
          <Form.Item label={t('Flow name')} required>
            <Input
              aria-label={t('Flow name')}
              value={definition.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </Form.Item>
          <Form.Item label={t('Description')}>
            <Input.TextArea
              aria-label={t('Description')}
              value={definition.description}
              onChange={(event) => change({ description: event.target.value })}
            />
          </Form.Item>
        </Form>
      )}
      {step === 1 && (
        <Card title={t('Request input fields')}>
          <InputSchemaEditor value={definition.inputSchema} onChange={(inputSchema) => change({ inputSchema })} />
        </Card>
      )}
      {step === 2 && (
        <Space direction="vertical" style={{ width: '100%' }}>
          {steps.map((item, index) => (
            <Card
              key={index}
              title={`${index + 1}. ${item.name}`}
              extra={
                <Space>
                  <Button disabled={!index} onClick={() => move(index, -1)} aria-label={t('Move step up')}>
                    ↑
                  </Button>
                  <Button
                    disabled={index === steps.length - 1}
                    onClick={() => move(index, 1)}
                    aria-label={t('Move step down')}
                  >
                    ↓
                  </Button>
                  <Button
                    danger
                    onClick={() =>
                      change({
                        steps: steps.filter((_, i) => i !== index).map((entry, i) => ({ ...entry, stepOrder: i + 1 })),
                      })
                    }
                  >
                    {t('Remove')}
                  </Button>
                </Space>
              }
            >
              <Row gutter={16}>
                <Col span={12}>
                  <Input
                    aria-label={t('Step name')}
                    value={item.name}
                    onChange={(event) => updateStep(index, { name: event.target.value })}
                  />
                </Col>
                <Col span={12}>
                  <Select
                    style={{ width: '100%' }}
                    aria-label={t('Action')}
                    value={item.endpointId || undefined}
                    onChange={(endpointId) => updateStep(index, { endpointId })}
                    options={endpoints
                      .filter((endpoint) => endpoint.enabled)
                      .map((endpoint) => ({ value: endpoint.id, label: endpoint.name }))}
                  />
                </Col>
              </Row>
              <Typography.Paragraph style={{ marginTop: 16 }}>{t('Map step input')}</Typography.Paragraph>
              <MappingFields
                value={item.inputMapping || {}}
                options={sourceOptions(index)}
                onChange={(inputMapping) => updateStep(index, { inputMapping })}
              />
              <Collapse
                style={{ marginTop: 16 }}
                items={[
                  {
                    key: 'advanced',
                    label: t('Advanced'),
                    children: (
                      <Space wrap>
                        <Input
                          aria-label={t('Output alias')}
                          value={item.outputAlias}
                          onChange={(event) => updateStep(index, { outputAlias: event.target.value })}
                        />
                        <Select
                          aria-label={t('On Error')}
                          value={item.onError}
                          options={['fail', 'skip', 'retry'].map((value) => ({ value, label: t(value) }))}
                          onChange={(onError: PipelineStepDef['onError']) =>
                            updateStep(index, { onError, retryCount: onError === 'retry' ? 2 : 0 })
                          }
                        />
                        {item.onError === 'retry' && (
                          <InputNumber
                            min={0}
                            max={5}
                            value={item.retryCount}
                            aria-label={t('Retry count')}
                            onChange={(retryCount) => updateStep(index, { retryCount: retryCount || 0 })}
                          />
                        )}
                        <JsonObjectEditor
                          value={item.condition || {}}
                          label={t('Step condition (JSON)')}
                          onChange={(condition) =>
                            updateStep(index, { condition: Object.keys(condition).length ? condition : null })
                          }
                        />
                      </Space>
                    ),
                  },
                ]}
              />
            </Card>
          ))}
          <Button
            onClick={() =>
              change({
                steps: [
                  ...steps,
                  {
                    id: 0,
                    pipelineId: draft.pipelineId,
                    endpointId: 0,
                    endpoint: {} as EndpointDef,
                    stepOrder: steps.length + 1,
                    name: t('New step'),
                    outputAlias: `step_${Date.now()}`,
                    inputMapping: {},
                    onError: 'fail',
                    retryCount: 0,
                  },
                ],
              })
            }
          >
            {t('Add step')}
          </Button>
        </Space>
      )}
      {step === 3 && (
        <Card title={t('Result fields')}>
          <MappingFields
            value={definition.outputMapping || {}}
            options={sourceOptions(steps.length)}
            onChange={(outputMapping) => change({ outputMapping })}
          />
        </Card>
      )}
      {step === 4 && (
        <>
          <Alert type="info" message={t('Save the draft, then run a test with your execution role')} />
          <Collapse
            items={[
              {
                key: 'permissions',
                label: t('Execution permissions'),
                children: (
                  <>
                    <Alert
                      type="info"
                      message={t('Add this flow to the execution role before testing')}
                      description={`${t('Flow')} #${draft.pipelineId}`}
                    />
                    <RolePolicyEditor roleName={roleName} api={api} />
                  </>
                ),
              },
            ]}
          />
          <Button disabled={dirty || !roleName} onClick={() => setTesting(true)}>
            {t('Test flow')}
          </Button>
          {testJob && roleName && (
            <RequestInspector
              id={testJob}
              roleName={roleName}
              onLoaded={(record) => setTestPassed(record.status === 'completed')}
            />
          )}
        </>
      )}
      {step === 5 && (
        <>
          <Alert
            type="info"
            message={t('Activation affects new requests. Running requests keep their admitted flow definition.')}
          />
          <PayloadView
            value={{ name: definition.name, steps: steps.map((item) => item.name), version: draft.version, testJob }}
          />
          <Button type="primary" loading={busy} disabled={dirty || !testJob || !testPassed} onClick={activate}>
            {t('Activate flow')}
          </Button>
        </>
      )}
      <Card style={{ position: 'sticky', bottom: 0, zIndex: 2 }}>
        <Space>
          <Button disabled={!step} onClick={() => setStep(step - 1)}>
            {t('Back')}
          </Button>
          <Button loading={busy} onClick={() => save()}>
            {t('Save draft')}
          </Button>
          <Button
            type="primary"
            loading={busy}
            disabled={step === 5 || (step === 4 && !testPassed)}
            onClick={() => navigate(step + 1)}
          >
            {t('Continue')}
          </Button>
        </Space>
      </Card>
      {testing && roleName && (
        <RequestComposer
          roleName={roleName}
          testFlow={{ definition, version: draft.version }}
          onClose={() => setTesting(false)}
          onCreated={(id) => {
            setTestJob(id);
            setTestPassed(false);
            setTesting(false);
          }}
        />
      )}
      <Modal
        open={historyOpen}
        title={t('Revision history')}
        onCancel={() => setHistoryOpen(false)}
        footer={null}
        width={720}
      >
        <Alert type="info" message={t('Restoring creates a draft. Test it before activation.')} />
        <Table
          rowKey="id"
          dataSource={history}
          columns={[
            { title: t('Revision'), dataIndex: 'id' },
            { title: t('Created'), dataIndex: 'createdAt' },
            {
              title: t('Action'),
              render: (_, row) => (
                <Button
                  onClick={() => {
                    if (dirty) Modal.confirm({ title: t('Discard unsaved changes?'), onOk: () => restore(row.id) });
                    else restore(row.id);
                  }}
                >
                  {t('Restore as draft')}
                </Button>
              ),
            },
          ]}
        />
      </Modal>
    </div>
  );
}
