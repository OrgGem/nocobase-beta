// SPDX-License-Identifier: Apache-2.0

import { Checkbox, Col, Collapse, Form, Input, InputNumber, Radio, Row, Select } from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DataSourceTypeOptions } from '@nocobase/plugin-data-source-manager/client-v2';

type CollectionOption = {
  label: string;
  value: string;
};

type EndpointMode = 'nodes' | 'cloud';
type AuthMode = 'none' | 'basic' | 'apiKey' | 'bearer';
type TlsMode = 'verify' | 'caFingerprint' | 'caCert' | 'skip';

interface ElasticsearchConfigFormProps {
  mode: 'create' | 'edit';
  type: DataSourceTypeOptions;
  initialValues?: Record<string, unknown>;
  loadCollections: (key?: string) => Promise<unknown>;
  loadCollectionsFromValues?: (values: Record<string, unknown>) => Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function toCollectionOptions(result: unknown): CollectionOption[] {
  const data = isRecord(result) ? result.data : undefined;
  const nestedData = isRecord(data) ? data.data : undefined;
  const list = Array.isArray(nestedData)
    ? nestedData
    : Array.isArray(data)
      ? data
      : Array.isArray(result)
        ? result
        : [];

  return list
    .map((item) => {
      const name = typeof item === 'string' ? item : isRecord(item) && typeof item.name === 'string' ? item.name : '';
      return name ? { label: name, value: name } : undefined;
    })
    .filter((item): item is CollectionOption => !!item);
}

function getInitialSelectedCollections(initialValues?: Record<string, unknown>): string[] {
  const options = isRecord(initialValues?.options) ? initialValues.options : {};
  const selectedCollections = options.selectedCollections;
  return Array.isArray(selectedCollections)
    ? selectedCollections.filter((item): item is string => typeof item === 'string')
    : [];
}

export function inferInitialEsFormModes(options: Record<string, unknown>): {
  endpointMode: EndpointMode;
  authMode: AuthMode;
  tlsMode: TlsMode;
} {
  const endpointMode: EndpointMode =
    options.endpointMode === 'cloud' || (typeof options.cloudId === 'string' && options.cloudId.trim().length > 0)
      ? 'cloud'
      : 'nodes';

  let authMode: AuthMode = 'none';
  if (
    options.authMode === 'none' ||
    options.authMode === 'basic' ||
    options.authMode === 'apiKey' ||
    options.authMode === 'bearer'
  ) {
    authMode = options.authMode;
  } else if (
    options.hasBearerToken === true ||
    (typeof options.bearerToken === 'string' && options.bearerToken.trim())
  ) {
    authMode = 'bearer';
  } else if (options.hasApiKey === true || (typeof options.apiKey === 'string' && options.apiKey.trim())) {
    authMode = 'apiKey';
  } else if (typeof options.username === 'string' && options.username.trim()) {
    authMode = 'basic';
  }

  let tlsMode: TlsMode = 'verify';
  if (
    options.tlsMode === 'verify' ||
    options.tlsMode === 'caFingerprint' ||
    options.tlsMode === 'caCert' ||
    options.tlsMode === 'skip'
  ) {
    tlsMode = options.tlsMode;
  } else if (typeof options.caFingerprint === 'string' && options.caFingerprint.trim()) {
    tlsMode = 'caFingerprint';
  } else if (options.hasCaCert === true || (typeof options.caCert === 'string' && options.caCert.trim())) {
    tlsMode = 'caCert';
  } else if (options.rejectUnauthorized === false) {
    tlsMode = 'skip';
  }

  return { endpointMode, authMode, tlsMode };
}

export const ElasticsearchConfigForm: React.FC<ElasticsearchConfigFormProps> = ({
  mode,
  initialValues,
  loadCollections,
  loadCollectionsFromValues,
}) => {
  const { t } = useTranslation(['plugin-data-source-elasticsearch', 'client'], { useSuspense: false });
  const form = Form.useFormInstance();

  const initialOpts = useMemo(
    () => (isRecord(initialValues?.options) ? initialValues.options : {}),
    [initialValues?.options],
  );
  const inferred = useMemo(() => inferInitialEsFormModes(initialOpts), [initialOpts]);

  const endpointMode: EndpointMode = Form.useWatch(['options', 'endpointMode'], form) || inferred.endpointMode;
  const authMode: AuthMode = Form.useWatch(['options', 'authMode'], form) || inferred.authMode;
  const tlsMode: TlsMode = Form.useWatch(['options', 'tlsMode'], form) || inferred.tlsMode;
  const addAllCollections = Form.useWatch(['options', 'addAllCollections'], form);

  const [collectionOptions, setCollectionOptions] = useState<CollectionOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (mode !== 'edit') {
      return;
    }

    const curOpts = isRecord(form.getFieldValue('options')) ? form.getFieldValue('options') : {};
    if (!curOpts.endpointMode || !curOpts.authMode || !curOpts.tlsMode) {
      form.setFieldsValue({
        options: {
          ...curOpts,
          endpointMode: curOpts.endpointMode || inferred.endpointMode,
          authMode: curOpts.authMode || inferred.authMode,
          tlsMode: curOpts.tlsMode || inferred.tlsMode,
        },
      });
    }

    const selectedCollections = getInitialSelectedCollections(initialValues);
    if (selectedCollections.length && !form.getFieldValue('collections')) {
      form.setFieldValue('collections', selectedCollections);
    }
  }, [form, inferred.authMode, inferred.endpointMode, inferred.tlsMode, initialValues, mode]);

  const handleLoadCollections = useCallback(async () => {
    setLoading(true);
    try {
      const values = form.getFieldsValue(true);
      const key = (initialValues?.key as string | undefined) || (values.key as string | undefined);
      const result = loadCollectionsFromValues
        ? await loadCollectionsFromValues({ ...values, ...(key ? { key } : {}) })
        : await loadCollections(key);
      setCollectionOptions(toCollectionOptions(result));
    } finally {
      setLoading(false);
    }
  }, [form, initialValues?.key, loadCollections, loadCollectionsFromValues]);

  const hasPassword = initialOpts.hasPassword === true;
  const hasApiKey = initialOpts.hasApiKey === true;
  const hasBearerToken = initialOpts.hasBearerToken === true;
  const hasCaCert = initialOpts.hasCaCert === true;

  return (
    <>
      <Form.Item name={['options', 'endpointMode']} label={t('Connection Mode')} initialValue={inferred.endpointMode}>
        <Radio.Group
          options={[
            { label: t('Node URLs'), value: 'nodes' },
            { label: t('Elastic Cloud ID'), value: 'cloud' },
          ]}
        />
      </Form.Item>

      {endpointMode === 'cloud' ? (
        <Form.Item
          name={['options', 'cloudId']}
          label={t('Elastic Cloud ID')}
          rules={[{ required: true }]}
          extra={t('Paste the Cloud ID from your Elastic Cloud deployment overview')}
        >
          <Input
            placeholder="deployment-name:dXMtZWFzdC0xLmF3cy5mb3VuZC5pbzo0NDMk..."
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Form.Item>
      ) : (
        <Form.Item
          name={['options', 'nodes']}
          label={t('Elasticsearch Nodes')}
          rules={[{ required: true }]}
          extra={t('Comma-separated list of Elasticsearch node URLs (HTTP or HTTPS)')}
        >
          <Input placeholder="https://localhost:9200" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>
      )}

      <Form.Item name={['options', 'authMode']} label={t('Authentication')} initialValue={inferred.authMode}>
        <Radio.Group
          options={[
            { label: t('None'), value: 'none' },
            { label: t('Basic Auth'), value: 'basic' },
            { label: t('API Key'), value: 'apiKey' },
            { label: t('Bearer Token'), value: 'bearer' },
          ]}
        />
      </Form.Item>

      {authMode === 'basic' && (
        <Row gutter={12}>
          <Col xs={24} md={12}>
            <Form.Item name={['options', 'username']} label={t('Username')} rules={[{ required: true }]}>
              <Input
                placeholder="elastic"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={['options', 'password']}
              label={t('Password')}
              extra={mode === 'edit' && hasPassword ? t('Leave blank to keep saved secret') : undefined}
            >
              <Input.Password
                autoComplete="new-password"
                placeholder={mode === 'edit' && hasPassword ? '••••••••' : undefined}
              />
            </Form.Item>
          </Col>
        </Row>
      )}

      {authMode === 'apiKey' && (
        <Form.Item
          name={['options', 'apiKey']}
          label={t('API Key')}
          rules={mode === 'edit' && hasApiKey ? undefined : [{ required: true }]}
          extra={
            mode === 'edit' && hasApiKey
              ? `${t('Leave blank to keep saved secret')} — ${t('API Key description')}`
              : t('API Key description')
          }
        >
          <Input.Password
            autoComplete="new-password"
            placeholder={mode === 'edit' && hasApiKey ? '••••••••' : 'id:api_key / base64'}
          />
        </Form.Item>
      )}

      {authMode === 'bearer' && (
        <Form.Item
          name={['options', 'bearerToken']}
          label={t('Bearer Token')}
          rules={mode === 'edit' && hasBearerToken ? undefined : [{ required: true }]}
          extra={
            mode === 'edit' && hasBearerToken
              ? t('Leave blank to keep saved secret')
              : t('Elasticsearch 8.x Service Account token (aae_...) or OIDC access token')
          }
        >
          <Input.Password
            autoComplete="new-password"
            placeholder={mode === 'edit' && hasBearerToken ? '••••••••' : 'aae_...'}
          />
        </Form.Item>
      )}

      {endpointMode !== 'cloud' && (
        <>
          <Form.Item name={['options', 'tlsMode']} label={t('TLS / SSL Verification')} initialValue={inferred.tlsMode}>
            <Radio.Group
              options={[
                { label: t('System CA'), value: 'verify' },
                { label: t('CA Fingerprint (ES 8.x)'), value: 'caFingerprint' },
                { label: t('Custom CA (PEM)'), value: 'caCert' },
                { label: t('Skip Verify'), value: 'skip' },
              ]}
            />
          </Form.Item>

          {tlsMode === 'caFingerprint' && (
            <Form.Item
              name={['options', 'caFingerprint']}
              label={t('HTTP CA SHA-256 Fingerprint')}
              rules={[
                { required: true },
                {
                  validator: async (_, val) => {
                    if (!val) return;
                    const cleaned = String(val).replace(/[\s:]/g, '');
                    if (!/^[0-9a-fA-F]{64}$/.test(cleaned)) {
                      throw new Error(t('Expected 64 hexadecimal characters (colons allowed)'));
                    }
                  },
                },
              ]}
              extra={t('Recommended for Elasticsearch 8.x self-generated HTTPS certificates')}
            >
              <Input
                placeholder="a1b2c3d4... (64 hex chars or AA:BB:CC:...)"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Form.Item>
          )}

          {tlsMode === 'caCert' && (
            <Form.Item
              name={['options', 'caCert']}
              label={t('CA Certificate (PEM)')}
              rules={mode === 'edit' && hasCaCert ? undefined : [{ required: true }]}
              extra={
                mode === 'edit' && hasCaCert
                  ? t('Leave blank to keep saved certificate')
                  : t('Paste the contents of Elasticsearch http_ca.crt')
              }
            >
              <Input.TextArea
                rows={4}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={
                  mode === 'edit' && hasCaCert
                    ? '-----BEGIN CERTIFICATE----- (saved)'
                    : '-----BEGIN CERTIFICATE-----\n...'
                }
              />
            </Form.Item>
          )}
        </>
      )}

      <Form.Item
        name={['options', 'indexPattern']}
        label={t('Index Pattern')}
        extra={t('Filter indices and ES 8.x Data Streams by pattern (e.g. logs-*, metrics-*-*)')}
      >
        <Input placeholder="*" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
      </Form.Item>

      <Form.Item
        name={['options', 'addAllCollections']}
        label={t('Load all collections')}
        valuePropName="checked"
        initialValue={true}
        extra={t('Uncheck for large log/Data Stream clusters used primarily with Elastic Report')}
      >
        <Checkbox />
      </Form.Item>

      {!addAllCollections ? (
        <Form.Item name="collections" label={t('Collections')}>
          <Select
            mode="multiple"
            allowClear
            loading={loading}
            options={collectionOptions}
            onFocus={handleLoadCollections}
            optionFilterProp="label"
          />
        </Form.Item>
      ) : null}

      <Collapse
        size="small"
        ghost
        items={[
          {
            key: 'advanced',
            label: t('Advanced Connection Settings'),
            children: (
              <Row gutter={12}>
                <Col xs={24} md={10}>
                  <Form.Item name={['options', 'tlsServerName']} label={t('TLS Server Name (SNI)')}>
                    <Input placeholder="es.internal.local" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                  </Form.Item>
                </Col>
                <Col xs={12} md={7}>
                  <Form.Item name={['options', 'requestTimeoutMs']} label={t('Request Timeout (ms)')}>
                    <InputNumber min={1000} max={300000} step={1000} placeholder="30000" style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col xs={12} md={7}>
                  <Form.Item name={['options', 'maxRetries']} label={t('Max Retries')}>
                    <InputNumber min={0} max={10} placeholder="3" style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col span={24}>
                  <Form.Item
                    name={['options', 'compression']}
                    label={t('Enable Gzip Compression')}
                    valuePropName="checked"
                  >
                    <Checkbox />
                  </Form.Item>
                </Col>
              </Row>
            ),
          },
        ]}
      />
    </>
  );
};

export default ElasticsearchConfigForm;
