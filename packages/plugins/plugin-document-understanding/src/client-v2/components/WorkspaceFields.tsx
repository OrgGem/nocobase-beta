// SPDX-License-Identifier: Apache-2.0
import React, { useState } from 'react';
import {
  Button,
  Collapse,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Typography,
  message,
} from 'antd';
import { isObject } from '../../shared/workspace';
import { useT } from '../locale';

export function schemaDefaults(schema?: Record<string, unknown> | null) {
  const properties = isObject(schema?.properties) ? schema.properties : {};
  return Object.fromEntries(
    Object.entries(properties)
      .filter(([, spec]) => isObject(spec) && spec.default !== undefined)
      .map(([key, spec]) => [
        key,
        isObject(spec)
          ? ['object', 'array'].includes(String(spec.type))
            ? JSON.stringify(spec.default, null, 2)
            : spec.default
          : undefined,
      ]),
  );
}

export function schemaInput(schema: Record<string, unknown> | null | undefined, values: Record<string, unknown>) {
  const result = { ...values };
  const properties = isObject(schema?.properties) ? schema.properties : {};
  for (const [key, spec] of Object.entries(properties)) {
    if (isObject(spec) && ['object', 'array'].includes(String(spec.type)) && typeof result[key] === 'string') {
      result[key] = result[key] === '' ? undefined : JSON.parse(String(result[key]));
    }
  }
  return result;
}

export function schemaFormValues(schema: Record<string, unknown> | null | undefined, values: Record<string, unknown>) {
  const properties = isObject(schema?.properties) ? schema.properties : {};
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      const spec = properties[key];
      return [
        key,
        isObject(spec) && ['object', 'array'].includes(String(spec.type)) ? JSON.stringify(value, null, 2) : value,
      ];
    }),
  );
}

export function SchemaFields({
  schema,
  lockedFields = [],
}: {
  schema?: Record<string, unknown> | null;
  lockedFields?: string[];
}) {
  const t = useT();
  const properties = isObject(schema?.properties) ? schema.properties : {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return (
    <>
      {Object.entries(properties).map(([key, raw]) => {
        const spec = isObject(raw) ? raw : {};
        const complex = ['object', 'array'].includes(String(spec.type));
        const control = Array.isArray(spec.enum) ? (
          <Select
            disabled={lockedFields.includes(key)}
            options={spec.enum.map((value) => ({ value, label: String(value) }))}
          />
        ) : spec.type === 'boolean' ? (
          <Radio.Group
            disabled={lockedFields.includes(key)}
            options={[
              { value: true, label: t('Yes') },
              { value: false, label: t('No') },
            ]}
          />
        ) : spec.type === 'number' || spec.type === 'integer' ? (
          <InputNumber
            disabled={lockedFields.includes(key)}
            style={{ width: '100%' }}
            precision={spec.type === 'integer' ? 0 : undefined}
          />
        ) : complex ? (
          <Input.TextArea disabled={lockedFields.includes(key)} rows={4} />
        ) : (
          <Input disabled={lockedFields.includes(key)} />
        );
        return (
          <Form.Item
            key={key}
            name={key}
            label={`${String(spec.title || key)}${lockedFields.includes(key) ? ` (${t('Locked by role')})` : ''}`}
            help={typeof spec.description === 'string' ? spec.description : undefined}
            rules={[
              { required: required.includes(key), message: t('This field is required') },
              ...(complex
                ? [
                    {
                      validator: async (_rule: unknown, value: unknown) => {
                        if (value === undefined || value === '') return;
                        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
                        if (spec.type === 'array' ? !Array.isArray(parsed) : !isObject(parsed))
                          throw new Error(t('Invalid JSON'));
                      },
                    },
                  ]
                : []),
            ]}
          >
            {control}
          </Form.Item>
        );
      })}
    </>
  );
}

export function PayloadView({ value, available = true }: { value: unknown; available?: boolean }) {
  const t = useT();
  if (!available || value === undefined) return <Typography.Text type="secondary">{t('Not recorded')}</Typography.Text>;
  const json = JSON.stringify(value, null, 2);
  return (
    <>
      {isObject(value) ? (
        <Descriptions
          bordered
          size="small"
          column={1}
          items={Object.entries(value).map(([key, item]) => ({
            key,
            label: key,
            children:
              isObject(item) || Array.isArray(item) ? (
                <Collapse
                  size="small"
                  items={[
                    {
                      key,
                      label: t('View data'),
                      children: (
                        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {JSON.stringify(item, null, 2)}
                        </pre>
                      ),
                    },
                  ]}
                />
              ) : (
                <Typography.Text copyable>{String(item)}</Typography.Text>
              ),
          }))}
        />
      ) : (
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {typeof value === 'string' ? value : json}
        </pre>
      )}
      <Button
        style={{ marginTop: 12 }}
        onClick={() => {
          const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = 'result.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}
      >
        {t('Download JSON')}
      </Button>
      <Collapse
        style={{ marginTop: 16 }}
        items={[
          {
            key: 'json',
            label: t('JSON'),
            children: (
              <>
                <Typography.Paragraph copyable={{ text: json }}>{t('Copy JSON')}</Typography.Paragraph>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13 }}>{json}</pre>
              </>
            ),
          },
        ]}
      />
    </>
  );
}

export function JsonObjectEditor({
  value,
  onChange,
  label,
}: {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  label?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  function apply() {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isObject(parsed)) throw new Error(t('Invalid JSON'));
      onChange(parsed);
      setOpen(false);
    } catch {
      message.error(t('Invalid JSON'));
    }
  }
  return (
    <>
      <Button
        onClick={() => {
          setText(JSON.stringify(value, null, 2));
          setOpen(true);
        }}
      >
        {label || t('Edit JSON')}
      </Button>
      <Modal title={label || t('Edit JSON')} open={open} width={800} onCancel={() => setOpen(false)} onOk={apply}>
        <Input.TextArea
          aria-label={t('JSON')}
          rows={16}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </Modal>
    </>
  );
}
