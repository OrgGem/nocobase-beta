// SPDX-License-Identifier: Apache-2.0

import { cleanup, render, screen } from '@testing-library/react';
import { Form, type FormInstance } from 'antd';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import S3PrivateStorageForm from '../S3PrivateStorageForm';

vi.mock('@nocobase/flow-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nocobase/flow-engine')>();
  return {
    ...actual,
    useFlowEngine: () => ({
      context: {
        t: (key: string) => key,
      },
    }),
  };
});

vi.mock('@nocobase/client-v2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nocobase/client-v2')>();
  return {
    ...actual,
    useApp: () => ({
      i18n: {
        t: (key: string) => key,
      },
    }),
    EnvVariableInput: (props: {
      id?: string;
      value?: string;
      password?: boolean;
      onChange?: (value: string) => void;
    }) => (
      <input
        id={props.id}
        type={props.password ? 'password' : 'text'}
        value={props.value ?? ''}
        onChange={(e) => props.onChange?.(e.target.value)}
      />
    ),
    FileSizeInput: (props: {
      id?: string;
      value?: number;
      min?: number;
      max?: number;
      onChange?: (value: number) => void;
    }) => (
      <input
        id={props.id}
        type="number"
        value={props.value ?? ''}
        onChange={(e) => props.onChange?.(Number(e.target.value))}
      />
    ),
  };
});

describe('S3PrivateStorageForm', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders Base URL as optional while keeping Region and Bucket required', () => {
    render(
      <Form>
        <S3PrivateStorageForm />
      </Form>,
    );

    const baseUrlLabel = document.querySelector('label[title="Base URL :"]');
    const regionLabel = document.querySelector('label[title="Region :"]');
    const bucketLabel = document.querySelector('label[title="Bucket :"]');

    expect(baseUrlLabel).toBeInTheDocument();
    expect(baseUrlLabel).not.toHaveClass('ant-form-item-required');
    expect(regionLabel).toHaveClass('ant-form-item-required');
    expect(bucketLabel).toHaveClass('ant-form-item-required');
    expect(
      screen.getByText('Optional. Leave blank because files are served via the private proxy endpoint.'),
    ).toBeInTheDocument();
  });

  it('passes validation when Base URL is empty or omitted', async () => {
    let formRef!: FormInstance;

    function TestWrapper({ initialValues }: { initialValues: Record<string, unknown> }) {
      const [form] = Form.useForm();
      formRef = form;
      return (
        <Form form={form} initialValues={initialValues}>
          <S3PrivateStorageForm />
        </Form>
      );
    }

    const { rerender } = render(
      <TestWrapper
        key="empty"
        initialValues={{
          title: 'Private S3',
          name: 's_private_1',
          baseUrl: '',
          options: { region: 'us-east-1', bucket: 'my-private-bucket' },
          rules: { size: 1024 * 1024 },
        }}
      />,
    );

    const emptyBaseUrlValues = await formRef.validateFields();
    expect(emptyBaseUrlValues.baseUrl).toBe('');

    rerender(
      <TestWrapper
        key="omitted"
        initialValues={{
          title: 'Private S3',
          name: 's_private_2',
          options: { region: 'us-east-1', bucket: 'my-private-bucket' },
          rules: { size: 1024 * 1024 },
        }}
      />,
    );

    const omittedBaseUrlValues = await formRef.validateFields();
    expect(omittedBaseUrlValues.baseUrl).toBeUndefined();
  });

  it('passes validation and preserves Base URL when optionally provided', async () => {
    let formRef!: FormInstance;

    function TestWrapper() {
      const [form] = Form.useForm();
      formRef = form;
      return (
        <Form
          form={form}
          initialValues={{
            title: 'Private S3',
            name: 's_private_3',
            baseUrl: 'https://cdn.example.com',
            options: { region: 'us-east-1', bucket: 'my-private-bucket' },
            rules: { size: 1024 * 1024 },
          }}
        >
          <S3PrivateStorageForm />
        </Form>
      );
    }

    render(<TestWrapper />);
    const values = await formRef.validateFields();
    expect(values.baseUrl).toBe('https://cdn.example.com');
  });
});
