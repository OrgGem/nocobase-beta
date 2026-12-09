// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import { Form, Button } from 'antd';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PayloadView, SchemaFields, schemaDefaults, schemaFormValues, schemaInput } from '../WorkspaceFields';

const translate = (key: string) => key;
vi.mock('../../locale', () => ({ useT: () => translate }));

it('preserves false, zero and null as results', () => {
  render(<PayloadView value={{ decision: false, total: 0, detail: null }} />);
  expect(screen.getByText('false')).toBeTruthy();
  expect(screen.getByText('0')).toBeTruthy();
  expect(screen.getByText('null')).toBeTruthy();
  expect(screen.queryByText('Not recorded')).toBeNull();
});

it('requires an explicit decision and accepts false as a valid decision', async () => {
  const onFinish = vi.fn();
  render(
    <Form onFinish={onFinish}>
      <SchemaFields
        schema={{ type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] }}
      />
      <Button htmlType="submit">Submit</Button>
    </Form>,
  );
  expect(screen.getByRole('radio', { name: 'Yes' })).not.toBeChecked();
  expect(screen.getByRole('radio', { name: 'No' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
  expect(await screen.findByText('This field is required')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'No' }));
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onFinish).toHaveBeenCalledWith({ approved: false }));
});

it('round trips typed defaults, nested input and optional empty JSON', () => {
  const schema = {
    properties: { options: { type: 'object', default: { enabled: false } }, count: { type: 'integer', default: 0 } },
  };
  expect(schemaInput(schema, schemaDefaults(schema))).toEqual({ options: { enabled: false }, count: 0 });
  expect(schemaInput(schema, { options: '' })).toEqual({ options: undefined });
  expect(schemaInput(schema, schemaFormValues(schema, { options: { list: [1] } }))).toEqual({ options: { list: [1] } });
});
