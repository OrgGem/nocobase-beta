/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect } from 'react';
import { Alert, Checkbox, Form, Select } from 'antd';
import { WorkflowVariableInput, WorkflowVariableTextArea } from '@nocobase/plugin-workflow/client-v2';
import {
  CRYPTO_DEFAULTS,
  MODERN_WORKFLOW_ALGORITHMS,
  WORKFLOW_CRYPTO_CBC_HELP,
  WORKFLOW_CRYPTO_KEY_HELP,
  WORKFLOW_CRYPTO_RESULT_HELP,
} from '../../shared/workflow';
import { useT } from '../locale';

export default function CryptoWorkflowFields() {
  const t = useT();
  const form = Form.useFormInstance();
  useEffect(() => {
    const saved = form.getFieldValue('config') as Record<string, unknown> | undefined;
    form.setFieldsValue({ config: { ...CRYPTO_DEFAULTS, ...saved } });
  }, [form]);
  const keySource = Form.useWatch(['config', 'keySource'], form) ?? CRYPTO_DEFAULTS.keySource;
  const keyMode = Form.useWatch(['config', 'keyMode'], form) ?? CRYPTO_DEFAULTS.keyMode;
  const operation = Form.useWatch(['config', 'operation'], form) ?? CRYPTO_DEFAULTS.operation;
  const algorithm = String(Form.useWatch(['config', 'algorithm'], form) ?? CRYPTO_DEFAULTS.algorithm);
  const isLegacyAlg = !(MODERN_WORKFLOW_ALGORITHMS as readonly string[]).includes(algorithm);
  const algorithmOptions = isLegacyAlg
    ? [...MODERN_WORKFLOW_ALGORITHMS, algorithm].map((value) => ({ value, label: t(value.toUpperCase()) }))
    : MODERN_WORKFLOW_ALGORITHMS.map((value) => ({ value, label: t(value.toUpperCase()) }));

  const keyModeOptions = [
    { value: 'raw', label: t('Raw key') },
    { value: 'hkdf', label: t('HKDF-SHA256 (recommended for secrets)') },
    { value: 'argon2id', label: t('Argon2id (recommended for passphrases)') },
    ...(keyMode === 'hash' ? [{ value: 'hash', label: t('SHA-256 (compatibility)') }] : []),
  ];

  return (
    <>
      <Form.Item name={['config', 'operation']} label={t('Operation')}>
        <Select
          options={['encrypt', 'decrypt'].map((value) => ({
            value,
            label: t(value === 'encrypt' ? 'Encrypt' : 'Decrypt'),
          }))}
        />
      </Form.Item>
      <Form.Item name={['config', 'algorithm']} label={t('Algorithm')}>
        <Select options={algorithmOptions} />
      </Form.Item>
      {algorithm.endsWith('-cbc') && <Alert type="warning" showIcon message={t(WORKFLOW_CRYPTO_CBC_HELP)} />}
      <Form.Item name={['config', 'keySource']} label={t('Key source')}>
        <Select
          options={[
            { value: 'key', label: t('Crypto Toolkit key') },
            { value: 'env', label: t('Environment variable') },
          ]}
        />
      </Form.Item>
      <Form.Item
        name={['config', 'keyRef']}
        label={t('Key reference')}
        extra={t(WORKFLOW_CRYPTO_KEY_HELP)}
        rules={[{ required: true }]}
      >
        <WorkflowVariableInput
          aria-label={t('Key reference')}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </Form.Item>
      {keySource === 'env' && (
        <>
          <Form.Item name={['config', 'keyMode']} label={t('Key processing')}>
            <Select options={keyModeOptions} />
          </Form.Item>
          {keyMode === 'hash' && (
            <Alert
              type="warning"
              showIcon
              message={t('Raw SHA-256 key derivation is deprecated; prefer HKDF-SHA256 or Argon2id.')}
            />
          )}
          {keyMode === 'raw' && (
            <Form.Item name={['config', 'keyEncoding']} label={t('Key encoding')}>
              <Select options={['base64', 'hex', 'utf8'].map((value) => ({ value, label: t(value) }))} />
            </Form.Item>
          )}
        </>
      )}
      {!algorithm.endsWith('-cbc') && (
        <Form.Item
          name={['config', 'aad']}
          label={t('Additional Authenticated Data (AAD)')}
          extra={t('Optional unencrypted context bound to the authentication tag (e.g. key ID, user ID, protocol).')}
        >
          <WorkflowVariableInput aria-label={t('Additional Authenticated Data (AAD)')} />
        </Form.Item>
      )}
      <Form.Item name={['config', 'input']} label={t('Input')} extra={t('Text or a workflow variable; maximum 1 MiB.')}>
        <WorkflowVariableTextArea aria-label={t('Input')} autoSize={{ minRows: 3, maxRows: 8 }} />
      </Form.Item>
      <Form.Item name={['config', 'encoding']} label={t('Ciphertext encoding')}>
        <Select options={['base64', 'hex'].map((value) => ({ value, label: t(value) }))} />
      </Form.Item>
      {operation === 'decrypt' && (
        <Form.Item name={['config', 'autoParseJson']} valuePropName="checked">
          <Checkbox>{t('Auto-parse JSON')}</Checkbox>
        </Form.Item>
      )}
      <Alert type="info" showIcon message={t(WORKFLOW_CRYPTO_RESULT_HELP)} />
    </>
  );
}
