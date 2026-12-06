/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Form, Input, InputNumber, Switch } from 'antd';
import { ApiOutlined, HourglassOutlined } from '@ant-design/icons';
import { Instruction, WorkflowTypedVariableInput } from '@nocobase/plugin-workflow/client-v2';
import { useTranslation } from 'react-i18next';
import { DEFAULT_TIMEOUT, MAX_TIMEOUT, NS, REGISTER, WAIT } from '../constants';

function label(key: string) {
  return '{{t("' + key + '", { ns: "' + NS + '" })}}';
}

export function RegistrationFields() {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance();
  const referenceField: string | undefined = Form.useWatch(['config', 'referenceField'], form);
  const referenceValue: unknown = Form.useWatch(['config', 'referenceValue'], form);
  const hasField = Boolean(referenceField?.trim());
  const hasValue = referenceValue != null && referenceValue !== '';
  return (
    <>
      <Form.Item
        name={['config', 'userId']}
        label={t('Integration user ID')}
        rules={[{ required: true, pattern: /^[1-9]\d{0,18}$/ }]}
      >
        <Input inputMode="numeric" />
      </Form.Item>
      <Form.Item
        name={['config', 'timeoutSeconds']}
        label={t('Callback timeout in seconds')}
        initialValue={DEFAULT_TIMEOUT}
        rules={[{ required: true }]}
      >
        <InputNumber min={1} max={MAX_TIMEOUT} precision={0} />
      </Form.Item>
      <Form.Item
        name={['config', 'referenceField']}
        label={t('Reference field in callback body')}
        dependencies={[['config', 'referenceValue']]}
        rules={[{ required: hasValue, whitespace: true, message: t('Invalid reference field or value') }]}
      >
        <Input placeholder="orderId" maxLength={255} />
      </Form.Item>
      <Form.Item
        name={['config', 'referenceValue']}
        label={t('Expected reference value')}
        dependencies={[['config', 'referenceField']]}
        rules={[{ required: hasField, message: t('Invalid reference field or value') }]}
      >
        <WorkflowTypedVariableInput types={['string', 'number']} />
      </Form.Item>
    </>
  );
}

export function WaitFields() {
  const { t } = useTranslation(NS);
  return (
    <>
      <Form.Item name={['config', 'waitId']} label={t('Wait ID from registration')} rules={[{ required: true }]}>
        <WorkflowTypedVariableInput types={['string']} />
      </Form.Item>
      <Form.Item
        name={['config', 'continueOnTimeout']}
        label={t('Continue on timeout')}
        valuePropName="checked"
        initialValue={false}
      >
        <Switch />
      </Form.Item>
    </>
  );
}

function variables(node: { key: string; title?: string }, fields: string[]) {
  return { value: node.key, label: node.title || node.key, children: fields.map((value) => ({ value, label: value })) };
}

export class RegisterCallback extends Instruction {
  type = REGISTER;
  title = label('Register callback');
  group = 'control';
  async = true;
  icon = (<ApiOutlined />);
  FieldsetLoader = async () => ({ default: RegistrationFields });
  useVariables(node: { key: string; title?: string }) {
    return variables(node, ['waitId', 'callbackPath', 'expiresAt']);
  }
}

export class WaitCallback extends Instruction {
  type = WAIT;
  title = label('Wait for callback');
  group = 'control';
  async = true;
  icon = (<HourglassOutlined />);
  FieldsetLoader = async () => ({ default: WaitFields });
  useVariables(node: { key: string; title?: string }) {
    return variables(node, ['outcome', 'body', 'waitId']);
  }
}
