// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Select, Steps, Upload, message } from 'antd';
import type { UploadFile } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import type { PipelineDef } from '../types';
import { errorMessage, unwrapData } from '../types';
import { useT } from '../locale';
import {
  SchemaFields,
  schemaDefaults,
  schemaFormValues,
  schemaInput,
  PayloadView,
  JsonObjectEditor,
} from './WorkspaceFields';
import type { WorkspaceRuntimeContext } from '../../shared/workspace';

function newSubmissionKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join(
    '',
  );
}

export function RequestComposer({
  roleName,
  onClose,
  onCreated,
  testFlow,
}: {
  roleName: string;
  onClose: () => void;
  onCreated: (id: number) => void;
  testFlow?: { definition: PipelineDef; version: number };
}) {
  const { api } = useFlowContext();
  const t = useT();
  const [flows, setFlows] = useState<PipelineDef[]>(testFlow ? [testFlow.definition] : []);
  const [selected, setSelected] = useState<number | undefined>(testFlow?.definition.id);
  const [step, setStep] = useState(testFlow ? 1 : 0);
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<WorkspaceRuntimeContext>();
  const [error, setError] = useState('');
  const [extraInput, setExtraInput] = useState<Record<string, unknown>>({});
  const [form] = Form.useForm();
  const flow = flows.find((item) => item.id === selected);
  const sent = useRef(false);
  const submissionKey = useRef(newSubmissionKey());
  useEffect(() => {
    let disposed = false;
    api
      .request({ url: 'docUnderstanding:getWorkspaceRuntimeContext', headers: { 'X-DU-Role': roleName } })
      .then((res) => {
        if (!disposed) setRuntime(unwrapData<WorkspaceRuntimeContext | undefined>(res, undefined));
      })
      .catch((cause) => {
        if (!disposed) setError(t(errorMessage(cause)));
      });
    if (!testFlow)
      api
        .request({ url: 'docUnderstanding:listWorkspaceFlows', headers: { 'X-DU-Role': roleName } })
        .then((res) => {
          if (!disposed) setFlows(unwrapData<PipelineDef[]>(res, []).filter((item) => item.enabled));
        })
        .catch((error) => {
          if (!disposed) message.error(t(errorMessage(error)));
        });
    return () => {
      disposed = true;
    };
  }, [api, roleName, testFlow, t]);
  useEffect(() => {
    form.resetFields();
    form.setFieldsValue({
      ...schemaDefaults(flow?.inputSchema),
      ...schemaFormValues(flow?.inputSchema, runtime?.requestDefaults || {}),
    });
    setExtraInput({});
  }, [flow, form, runtime]);
  async function next() {
    if (!flow) return;
    if (step === 1) {
      submissionKey.current = newSubmissionKey();
      try {
        setInput({ ...extraInput, ...schemaInput(flow.inputSchema, await form.validateFields()) });
      } catch {
        return;
      }
    }
    setStep(step + 1);
  }
  async function submit() {
    if (!flow || sent.current) return;
    sent.current = true;
    setBusy(true);
    try {
      const body = new FormData();
      body.append('submissionKey', submissionKey.current);
      body.append('pipelineId', String(flow.id));
      body.append('input', JSON.stringify(input));
      if (testFlow) body.append('draftVersion', String(testFlow.version));
      else body.append('expectedRevisionId', String(flow.activeRevisionId || 0));
      for (const file of files) if (file.originFileObj) body.append('documents', file.originFileObj, file.name);
      const res = await api.request({
        url: testFlow ? 'docUnderstanding:testFlowDraft' : 'docUnderstanding:executePipeline',
        headers: { 'X-DU-Role': roleName },
        method: 'POST',
        data: body,
      });
      const result = unwrapData<{ jobId: number }>(res, { jobId: 0 });
      if (result.jobId) onCreated(result.jobId);
      else throw new Error(t('Request was not accepted'));
    } catch (error) {
      message.error(t(errorMessage(error)));
      sent.current = false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      width={900}
      title={testFlow ? t('Test flow') : t('New request')}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      maskClosable={!busy}
      footer={[
        <Button key="back" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>
          {t('Back')}
        </Button>,
        <Button
          key="next"
          type="primary"
          loading={busy}
          disabled={
            !flow ||
            !runtime?.runtimeActions.includes('executePipeline') ||
            !runtime.allowedPipelineIds.includes(flow.id)
          }
          onClick={step < 2 ? next : submit}
        >
          {step < 2 ? t('Continue') : t('Submit request')}
        </Button>,
      ]}
    >
      <Form form={form} layout="vertical">
        {error && <Alert type="error" message={t(error)} />}
        {runtime &&
          flow &&
          (!runtime.runtimeActions.includes('executePipeline') || !runtime.allowedPipelineIds.includes(flow.id)) && (
            <Alert type="warning" message={t('The execution role needs permission to run this flow')} />
          )}
        <Steps
          current={step}
          size="small"
          style={{ marginBottom: 24 }}
          items={[{ title: t('Choose flow') }, { title: t('Documents and input') }, { title: t('Review and submit') }]}
        />
        {step === 0 && (
          <Select
            style={{ width: '100%' }}
            aria-label={t('Choose flow')}
            value={selected}
            onChange={setSelected}
            options={flows.map((item) => ({ value: item.id, label: item.name }))}
          />
        )}
        {step === 1 && (
          <>
            <Alert type="info" message={t('Up to 5 files, 20 MB per file')} style={{ marginBottom: 16 }} />
            <Upload.Dragger
              disabled={!runtime?.runtimeActions.includes('upload')}
              multiple
              maxCount={5}
              beforeUpload={(file) => {
                if (file.size > 20 * 1024 * 1024) {
                  message.error(t('File is too large'));
                  return Upload.LIST_IGNORE;
                }
                return false;
              }}
              fileList={files}
              onChange={({ fileList }) => setFiles(fileList)}
            >
              <p>{t('Drop documents here or click to select')}</p>
            </Upload.Dragger>
            <div style={{ marginTop: 16 }}>
              <SchemaFields schema={flow?.inputSchema} lockedFields={runtime?.lockedFields} />
            </div>
            <JsonObjectEditor value={extraInput} onChange={setExtraInput} label={t('Additional input (JSON)')} />
          </>
        )}
        {step === 2 && (
          <>
            <Alert
              type="info"
              message={testFlow ? t('Test runs execute real actions and may incur provider costs') : flow?.name}
              style={{ marginBottom: 16 }}
            />
            <PayloadView
              value={{
                documents: files.map((file) => file.name),
                submittedInput: input,
                effectiveInput: {
                  ...runtime?.requestDefaults,
                  ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)),
                },
              }}
            />
          </>
        )}
      </Form>
    </Modal>
  );
}
