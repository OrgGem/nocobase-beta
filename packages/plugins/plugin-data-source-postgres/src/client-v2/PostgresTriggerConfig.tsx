/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState } from 'react';
import type { Application } from '@nocobase/client-v2';
import type { TriggerLoaderOf } from '@nocobase/plugin-workflow/client-v2';
import { useFlowEngine, type Collection, type DataSourceManager } from '@nocobase/flow-engine';
import { Alert, Button, Cascader, Collapse, Form, Input, Modal, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { DATA_SOURCE_TYPE, NAMESPACE } from '../constants';
import { postgresDeleteSql } from '../delete-sql';
import { postgresNotifySql } from '../notify-sql';
import { recordKey, resolveTarget, validTableName } from './postgres-trigger';

export function postgresCollectionOptions(manager: DataSourceManager) {
  return manager
    .getDataSources()
    .filter((source) => source.key !== 'main' && source.options.type === DATA_SOURCE_TYPE)
    .map((source) => ({
      value: source.key,
      label: source.displayName,
      children: source
        .getCollections()
        .filter(recordKey)
        .map((collection) => ({ value: collection.name, label: collection.title })),
    }))
    .filter((source) => source.children.length);
}

type WorkflowFields = Pick<
  typeof import('@nocobase/plugin-workflow/client-v2'),
  'FieldsSelect' | 'ConditionField' | 'AppendsSelect'
>;

// Both runtimes expose the workflow UI through RequireJS. Loading it only for the editor keeps Workflow optional.
function loadRuntime(loader: Application['requirejs']) {
  return new Promise<
    WorkflowFields & Pick<typeof import('@nocobase/plugin-workflow/client-v2'), 'useCurrentWorkflowContext'>
  >((resolve, reject) => loader.requirejs(['@nocobase/plugin-workflow/client-v2'], resolve, reject));
}

export async function loadEditor(loader: Application['requirejs']) {
  const fields = await loadRuntime(loader);
  return { default: () => <PostgresTriggerConfig fields={fields} /> };
}

export async function loadManual(loader: Application['requirejs'], loadRecord: TriggerLoaderOf) {
  const [{ useCurrentWorkflowContext }, { default: TriggerRecord }] = await Promise.all([
    loadRuntime(loader),
    loadRecord(),
  ]);
  function ManualEvent() {
    const { t } = useTranslation(NAMESPACE);
    const workflow = useCurrentWorkflowContext();
    return (
      <>
        {workflow.config?.mode === 3 && (
          <Form.Item name="operation" label={t('Operation')} initialValue="INSERT">
            <Select
              options={[
                { value: 'INSERT', label: t('After record added') },
                { value: 'UPDATE', label: t('After record updated') },
              ]}
            />
          </Form.Item>
        )}
        {workflow.config?.mode === 4 && (
          <Alert
            type="info"
            showIcon
            message={t(
              'This test simulates a deletion using the selected record’s current data. It does not delete the record.',
            )}
          />
        )}
        <TriggerRecord />
      </>
    );
  }
  return { default: ManualEvent };
}

function EventFields({
  collection,
  view,
  mode,
  fields,
}: {
  collection: string;
  view: boolean;
  mode: number;
  fields: WorkflowFields;
}) {
  const { t } = useTranslation(NAMESPACE);
  const { FieldsSelect, ConditionField, AppendsSelect } = fields;
  return (
    <>
      {(mode === 2 || mode === 3) && (
        <Form.Item
          name={['config', 'changed']}
          label={t('Changed fields')}
          extra={
            view
              ? t('For views, choose fields named like the source columns or mapped to the source key.')
              : t('Run on updates to any selected field. Leave blank to accept all updates.')
          }
        >
          <FieldsSelect
            collection={collection}
            mode="multiple"
            placeholder={t('Select field')}
            filter={(field) =>
              !field.hidden &&
              !field.uiSchema?.['x-read-pretty'] &&
              !['linkTo', 'hasOne', 'hasMany', 'belongsToMany'].includes(field.type)
            }
          />
        </Form.Item>
      )}
      <Form.Item name={['config', 'condition']} label={t('Only triggers when match conditions')}>
        <ConditionField collection={collection} rightAsVariable={false} />
      </Form.Item>
      <Form.Item name={['config', 'appends']} label={t('Preload associations')}>
        <AppendsSelect collection={collection} />
      </Form.Item>
    </>
  );
}

type SetupTarget = { collection: string; sourceTable?: string; sourceKey?: string };

function SetupSql({
  target,
  deleting,
  schema,
  table,
  column,
  columns,
  view,
  viewKey,
}: {
  target?: SetupTarget;
  deleting: boolean;
  schema?: string;
  table?: string;
  column?: string;
  columns: string[];
  view?: string;
  viewKey?: string;
}) {
  const { t } = useTranslation(NAMESPACE);
  const { api } = useFlowEngine().context;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string>();
  const sql = !target
    ? ''
    : deleting
      ? postgresDeleteSql(schema || '<schema>', table, column, columns, view, viewKey)
      : postgresNotifySql(schema || '<schema>', table, column);
  const install = async () => {
    if (!target || pending) return;
    setPending(true);
    try {
      await api.request({
        url: 'dataSources:setupPostgresNotifications',
        method: 'post',
        data: deleting ? { ...target, mode: 4 } : target,
        skipNotify: true,
      });
      setSuccess(true);
      setOpen(false);
    } catch (err) {
      const response = (err as { response?: { data?: { errors?: { message?: string }[] } } })?.response;
      setError(
        response?.data?.errors?.[0]?.message ||
          t('Could not set up notifications. Ask the database administrator to run the setup SQL.'),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        {deleting
          ? t(
              'Set up DELETE notifications separately from INSERT and UPDATE, or ask the database administrator to run the SQL.',
            )
          : t('Set up notifications once per source table, or ask the database administrator to run the SQL.')}{' '}
        {t('Activating a workflow does not apply the setup SQL.')}
      </Typography.Text>
      {success ? (
        <Alert type="success" showIcon message={t('PostgreSQL notifications are configured.')} />
      ) : (
        <Button
          disabled={!target}
          onClick={() => {
            setError(undefined);
            setOpen(true);
          }}
        >
          {t('Set up notifications')}
        </Button>
      )}
      <Modal
        open={open}
        title={t('Set up PostgreSQL notifications?')}
        confirmLoading={pending}
        okText={t('Apply setup')}
        onOk={install}
        onCancel={() => setOpen(false)}
      >
        <Typography.Paragraph>
          {deleting
            ? t(
                'Enable DELETE notifications? The external database will temporarily store record data captured before deletion. Canceling workflow editing will not undo this change.',
              )
            : t(
                'Create the notification function and trigger in the external database? Matching setups are reused. Canceling workflow editing will not undo this change.',
              )}
        </Typography.Paragraph>
        <Typography.Paragraph>
          {t(
            'Automatic setup requires the NocoBase root role and a PostgreSQL connection with table ownership and CREATE on the schema.',
          )}
        </Typography.Paragraph>
        {deleting && (
          <Typography.Paragraph>
            {t(
              'Snapshots expire after one hour. Later deletes clean them up. If deletes stop, expired data can remain in PostgreSQL.',
            )}
          </Typography.Paragraph>
        )}
        <Typography.Paragraph code>
          {target?.collection} → {schema ? schema + '.' : ''}
          {table} ({column})
        </Typography.Paragraph>
        {error && <Alert type="error" showIcon message={error} />}
      </Modal>
      {sql && (
        <Collapse
          size="small"
          items={[
            {
              key: 'sql',
              label: t('PostgreSQL setup SQL'),
              children: (
                <>
                  <Typography.Paragraph>
                    {t(
                      'Check the schema and source column before running this SQL. The column value must match the selected record key.',
                    )}
                  </Typography.Paragraph>
                  {!deleting && (
                    <Typography.Paragraph>
                      {t(
                        'Existing objects are never replaced automatically. For changed fields on version 2.2.0 setups, ask a database administrator to review and run the updated SQL.',
                      )}
                    </Typography.Paragraph>
                  )}
                  <Typography.Paragraph copyable={{ text: sql }}>
                    <pre>{sql}</pre>
                  </Typography.Paragraph>
                </>
              ),
            },
          ]}
        />
      )}
    </Space>
  );
}

export default function PostgresTriggerConfig({ fields }: { fields?: WorkflowFields }) {
  const { t } = useTranslation(NAMESPACE);
  const manager = useFlowEngine().context.dataSourceManager;
  const form = Form.useFormInstance();
  const selected: string | undefined = Form.useWatch(['config', 'collection'], form);
  const mode: number = Form.useWatch(['config', 'mode'], form);
  const deleting = mode === 4;
  const sourceTable: string | undefined = Form.useWatch(['config', 'sourceTable'], form);
  const sourceKey: string | undefined = Form.useWatch(['config', 'sourceKey'], form);
  const collection = resolveTarget(manager, selected);
  const view = Boolean(collection?.options.view || collection?.template === 'view');
  const physicalName = collection?.options.tableName || collection?.name;
  const table = view ? sourceTable : physicalName;
  const key = collection && recordKey(collection);
  const field = collection?.getField(key)?.options;
  const defaultColumn = field?.field || field?.columnName || key;
  const column = (view && sourceKey) || defaultColumn;
  const target =
    collection && validTableName(table) && validTableName(column)
      ? { collection: selected, ...(view ? { sourceTable, sourceKey: sourceKey || undefined } : {}) }
      : undefined;
  const targetHint = t('Select an external PostgreSQL table or view with a single record key');
  const identifier = {
    validator: (_: unknown, value: string) =>
      !value || validTableName(value)
        ? Promise.resolve()
        : Promise.reject(new Error(t('Invalid PostgreSQL identifier'))),
  };
  return (
    <>
      <Form.Item
        name={['config', 'collection']}
        label={t('Collection')}
        rules={[{ required: true, message: targetHint }]}
        getValueProps={(value?: string) => ({ value: value?.split(':') })}
        normalize={(path?: string[]) => (path?.length === 2 ? path.join(':') : undefined)}
      >
        <Cascader
          disabled={!!fields}
          showSearch
          options={postgresCollectionOptions(manager)}
          placeholder={targetHint}
          notFoundContent={targetHint}
          onChange={() => form.setFieldsValue({ config: { sourceTable: undefined, sourceKey: undefined } })}
        />
      </Form.Item>
      <Form.Item
        name={['config', 'mode']}
        initialValue={form.getFieldValue(['config', 'mode']) === undefined ? 3 : undefined}
        label={t('Trigger on')}
        rules={[{ required: true }]}
      >
        <Select
          options={[
            { value: 1, label: t('After record added') },
            { value: 2, label: t('After record updated') },
            { value: 3, label: t('After record added or updated') },
            { value: 4, label: t('After record deleted') },
          ]}
          onChange={(value) => {
            if (value === 4) {
              form.setFieldsValue({ config: { changed: undefined, condition: undefined, appends: undefined } });
            } else if (value === 1) {
              form.setFieldValue(['config', 'changed'], undefined);
            }
          }}
        />
      </Form.Item>
      {fields && collection && !deleting && (
        <EventFields fields={fields} collection={selected} view={view} mode={mode} />
      )}
      {view && (
        <>
          <Form.Item
            name={['config', 'sourceTable']}
            normalize={(value: string) => value.trim()}
            label={t('Source table')}
            preserve={false}
            extra={t('Enter the physical table name in the same schema as the view.')}
            rules={[
              { required: true, whitespace: true, message: t('Specify the source table for this view') },
              identifier,
            ]}
            validateFirst
          >
            <Input />
          </Form.Item>
          <Form.Item
            name={['config', 'sourceKey']}
            label={t('Source key column')}
            preserve={false}
            normalize={(value: string) => value.trim()}
            rules={[identifier]}
            extra={t('Leave blank if the source column has the same name as the view key.')}
          >
            <Input placeholder={defaultColumn} />
          </Form.Item>
        </>
      )}
      <SetupSql
        key={JSON.stringify([target, deleting])}
        target={target}
        deleting={deleting}
        schema={collection?.options.schema}
        table={table}
        column={column}
        columns={
          collection
            ?.getFields()
            .filter((f) => !f.options.hidden && !f.isAssociationField())
            .map((f) => f.options.field || f.options.columnName || f.name) || []
        }
        view={view ? physicalName : undefined}
        viewKey={view ? defaultColumn : undefined}
      />
    </>
  );
}
