/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState } from 'react';
import { useDebounce, useRequest } from 'ahooks';
import { Button, Form, Input, Pagination, Select, Space } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useFlowEngineContext } from '@nocobase/flow-engine';
import { WorkflowTypedVariableInput } from '@nocobase/plugin-workflow/client-v2';
import { isParameterName, NAMESPACE } from '../common';

interface Target {
  key: string;
  title: string;
  type: string;
}

const PAGE_SIZE = 50;

function TargetField() {
  const { t } = useTranslation(NAMESPACE);
  const { api } = useFlowEngineContext();
  const form = Form.useFormInstance();
  const selected: string | undefined = Form.useWatch(['config', 'workflowKey'], form);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const query = useDebounce(search.trim(), { wait: 250 });
  const { data, loading, error } = useRequest(
    async () => {
      const resource = api.resource('workflows');
      const params = { workflowCallTargets: 1, fields: ['key', 'title', 'type'], sort: ['title', 'key'] };
      const response = await resource.list({
        ...params,
        page,
        pageSize: PAGE_SIZE,
        filter: query ? { title: { $includes: query } } : {},
      });
      const targets: Target[] = response.data.data;
      const total: number = response.data.meta?.count ?? targets.length;
      if (!selected || targets.some((target) => target.key === selected)) return { targets, total };
      const saved = await resource.list({ ...params, filter: { key: selected }, pageSize: 1 });
      return { targets: targets.concat(saved.data.data), total };
    },
    { refreshDeps: [api, query, selected, page] },
  );

  return (
    <Form.Item
      name={['config', 'workflowKey']}
      label={t('Child workflow')}
      rules={[{ required: true, message: t('Select a child workflow.') }]}
      extra={error ? t('Unable to load workflows.') : t('Select an enabled synchronous workflow.')}
    >
      <Select
        showSearch
        filterOption={false}
        onSearch={(value) => {
          setSearch(value);
          setPage(1);
        }}
        onSelect={(key, option) => {
          if (key !== selected)
            form.setFieldValue(['config', 'inputs'], option.triggerType === 'collection' ? { data: null } : {});
          setSearch('');
          setPage(1);
        }}
        loading={loading}
        dropdownRender={(menu) => (
          <>
            {menu}
            {data && data.total > PAGE_SIZE && (
              <div onMouseDown={(event) => event.preventDefault()}>
                <Pagination
                  size="small"
                  current={page}
                  pageSize={PAGE_SIZE}
                  total={data.total}
                  showSizeChanger={false}
                  onChange={setPage}
                />
              </div>
            )}
          </>
        )}
        options={data?.targets.map((target) => ({
          value: target.key,
          label: `${target.title || target.key} (${target.type})`,
          triggerType: target.type,
        }))}
      />
    </Form.Item>
  );
}

interface ParameterEditorProps {
  value?: Record<string, unknown>;
  onChange?: (inputs: Record<string, unknown>) => void;
}

function ParameterEditor({ value = {}, onChange }: ParameterEditorProps) {
  const { t } = useTranslation(NAMESPACE);
  const [draft, setDraft] = useState('');
  const name = draft.trim();
  const canAdd = isParameterName(name) && !Object.prototype.hasOwnProperty.call(value, name);

  function addParameter() {
    if (!canAdd) return;
    onChange?.({ ...value, [name]: null });
    setDraft('');
  }

  function removeParameter(key: string) {
    const next = { ...value };
    delete next[key];
    onChange?.(next);
  }

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {Object.keys(value).length > 0 && (
        <table style={{ width: '100%', textAlign: 'start' }}>
          <thead>
            <tr>
              <th scope="col">{t('Parameter')}</th>
              <th scope="col">{t('Value')}</th>
              <td />
            </tr>
          </thead>
          <tbody>
            {Object.entries(value).map(([key, parameter]) => (
              <tr key={key}>
                <th scope="row">{key}</th>
                <td>
                  <WorkflowTypedVariableInput
                    value={parameter}
                    onChange={(next) => onChange?.({ ...value, [key]: next ?? null })}
                  />
                </td>
                <td>
                  <Button
                    type="text"
                    aria-label={t('Remove {{name}}', { name: key })}
                    icon={<DeleteOutlined />}
                    onClick={() => removeParameter(key)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Space.Compact>
        <Input
          aria-label={t('Parameter name')}
          placeholder={t('Parameter name')}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPressEnter={(event) => {
            event.preventDefault();
            addParameter();
          }}
        />
        <Button disabled={!canAdd} onClick={addParameter}>
          {t('Add parameter')}
        </Button>
      </Space.Compact>
    </Space>
  );
}

export function CallPreset() {
  return (
    <>
      <TargetField />
      <Form.Item name={['config', 'inputs']} hidden getValueProps={() => ({})}>
        <Input />
      </Form.Item>
    </>
  );
}

export default function CallFields() {
  const { t } = useTranslation(NAMESPACE);
  const workflowKey: string | undefined = Form.useWatch(['config', 'workflowKey']);
  return (
    <>
      <TargetField />
      <Form.Item label={t('Trigger inputs')} name={['config', 'inputs']}>
        <ParameterEditor key={workflowKey} />
      </Form.Item>
    </>
  );
}
