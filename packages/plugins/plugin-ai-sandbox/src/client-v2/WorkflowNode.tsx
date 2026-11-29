/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Button, Form, Input, InputNumber, Select, Space, Alert } from 'antd';
import { TypedVariableInput } from '@nocobase/client-v2';
import { Instruction, useWorkflowVariableOptions } from '@nocobase/plugin-workflow/client-v2';
import { useTranslation } from 'react-i18next';
import { NODE, NS } from '../shared/protocol';

function SandboxFieldset() {
  const { t } = useTranslation(NS);
  const metaTree = useWorkflowVariableOptions();
  return (
    <>
      <Alert
        type="info"
        showIcon
        message={t('Backend code runs in the configured isolated runner')}
        style={{ marginBottom: 16 }}
      />
      <Form.Item name={['config', 'language']} label={t('Runtime')} initialValue="python" rules={[{ required: true }]}>
        <Select
          options={[
            { value: 'python', label: 'Python' },
            { value: 'nodejs', label: 'Node.js' },
          ]}
        />
      </Form.Item>
      <Form.Item label={t('Input arguments')}>
        <Form.List name={['config', 'arguments']}>
          {(fields, { add, remove }) => (
            <Space direction="vertical" style={{ width: '100%' }}>
              {fields.map((field) => (
                <Space key={field.key} align="start">
                  <Form.Item
                    name={[field.name, 'name']}
                    rules={[{ required: true, pattern: /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/ }]}
                  >
                    <Input aria-label={t('Argument name')} placeholder={t('Argument name')} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'value']}>
                    <TypedVariableInput
                      metaTree={metaTree}
                      types={['string', 'number', 'boolean', 'date', 'object']}
                      placeholder={t('Value')}
                    />
                  </Form.Item>
                  <Button onClick={() => remove(field.name)} aria-label={t('Remove argument')}>
                    {t('Remove')}
                  </Button>
                </Space>
              ))}
              <Button onClick={() => add({ value: '' })}>{t('Add argument')}</Button>
            </Space>
          )}
        </Form.List>
      </Form.Item>
      <Form.Item
        name={['config', 'code']}
        label={t('Code')}
        rules={[{ required: true, max: 64000 }]}
        extra={t(
          'Read input and assign result. Write output files using nb.emit_file in Python or emit_file in Node.js.',
        )}
      >
        <Input.TextArea rows={12} spellCheck={false} aria-label={t('Code')} />
      </Form.Item>
      <Form.Item
        name={['config', 'timeoutMs']}
        label={t('Timeout (milliseconds)')}
        initialValue={30000}
        rules={[{ required: true }]}
      >
        <InputNumber min={100} max={120000} precision={0} />
      </Form.Item>
    </>
  );
}

export default class SandboxWorkflowNode extends Instruction {
  type = NODE;
  title = `{{t("AI Sandbox", { ns: "${NS}" })}}`;
  group = 'extended';
  description = `{{t("Execute Python or Node.js in a separate container", { ns: "${NS}" })}}`;
  FieldsetLoader = async () => ({ default: SandboxFieldset });
  createDefaultConfig() {
    return { language: 'python', code: 'result = input', arguments: [], timeoutMs: 30000 };
  }
  useVariables({ key, title }: { key: string; title?: string }) {
    return { value: key, label: title };
  }
}
