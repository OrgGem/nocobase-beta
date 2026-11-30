// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Checkbox, Form, Input, Popconfirm, Select, Space, Table, Tag, message } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import {
  createIndex,
  dropIndex,
  fetchIndexes,
  fetchStatistics,
  formatIndexField,
  unwrapResponse,
  type CollectionSummary,
  type IndexFieldInput,
  type IndexInfo,
  type OverviewStatisticsResult,
} from '../api/database-plus';
import { useT } from '../locale';

interface IndexesPaneProps {
  dataSource?: string;
  collections?: CollectionSummary[];
  initialCollection?: string;
  isSqlSupported?: boolean;
}

function buildSuggestedIndexName(tableName: string, columns: string[], unique: boolean): string {
  if (!tableName || !columns.length) return '';
  const prefix = unique ? 'uniq' : 'idx';
  const raw = `${prefix}_${tableName}_${columns.join('_')}`.replace(/[^A-Za-z0-9_]/g, '_');
  return raw.slice(0, 63);
}

export default function IndexesPane({
  dataSource = 'main',
  collections,
  initialCollection,
  isSqlSupported = true,
}: IndexesPaneProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [selectedCollectionName, setSelectedCollectionName] = useState<string>();
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [fields, setFields] = useState<string[]>([]);
  const [columnOrders, setColumnOrders] = useState<Record<string, 'ASC' | 'DESC'>>({});
  const [unique, setUnique] = useState(false);

  const { data: fallbackOverview } = useRequest(
    async () => unwrapResponse<OverviewStatisticsResult>(await fetchStatistics(api, '', { dataSource })),
    {
      ready: collections === undefined,
      refreshDeps: [dataSource],
    },
  );

  const collectionList = useMemo(
    () => collections ?? fallbackOverview?.collections ?? [],
    [collections, fallbackOverview?.collections],
  );

  const selectedCollection = useMemo(
    () => collectionList.find((item) => item.name === selectedCollectionName),
    [collectionList, selectedCollectionName],
  );
  const selectedTableName = selectedCollection?.tableName;

  const columnOptions = useMemo(
    () =>
      (selectedCollection?.columns ?? []).map((col) => ({
        value: col.name,
        label: `${col.title} (${col.name}) — ${col.type}`,
      })),
    [selectedCollection],
  );

  const {
    data: indexes,
    loading,
    run: loadIndexes,
  } = useRequest(
    async (tableName: string) =>
      unwrapResponse<{ indexes: IndexInfo[] }>(await fetchIndexes(api, tableName, dataSource)),
    {
      manual: true,
      onError: (error: unknown) => message.error(error instanceof Error ? error.message : String(error)),
    },
  );

  useEffect(() => {
    setSelectedCollectionName(undefined);
    setName('');
    setNameTouched(false);
    setFields([]);
    setColumnOrders({});
    setUnique(false);
  }, [dataSource]);

  useEffect(() => {
    if (initialCollection && collectionList.length > 0) {
      const target = collectionList.find(
        (item) => item.name === initialCollection || item.tableName === initialCollection,
      );
      if (target) {
        setSelectedCollectionName(target.name);
        loadIndexes(target.tableName);
      }
    }
  }, [initialCollection, collectionList, loadIndexes]);

  useEffect(() => {
    if (!nameTouched && selectedTableName) {
      setName(buildSuggestedIndexName(selectedTableName, fields, unique));
    }
  }, [fields, unique, selectedTableName, nameTouched]);

  const { run: addIndex, loading: adding } = useRequest(
    async () => {
      if (!selectedTableName) return;
      const formattedFields: IndexFieldInput[] = fields.map((col) => {
        const order = columnOrders[col];
        return order && order !== 'ASC' ? { attribute: col, order } : col;
      });
      await createIndex(api, {
        tableName: selectedTableName,
        name: name.trim(),
        fields: formattedFields,
        unique,
        dataSource,
      });
      loadIndexes(selectedTableName);
    },
    {
      manual: true,
      onSuccess: () => {
        message.success(t('Index added'));
        setName('');
        setNameTouched(false);
        setFields([]);
        setColumnOrders({});
        setUnique(false);
      },
      onError: (error: unknown) => message.error(error instanceof Error ? error.message : String(error)),
    },
  );

  const { run: removeIndex, loading: removing } = useRequest(
    async (indexName: string) => {
      if (!selectedTableName) return;
      await dropIndex(api, selectedTableName, indexName, dataSource);
      loadIndexes(selectedTableName);
    },
    {
      manual: true,
      onSuccess: () => message.success(t('Index removed')),
      onError: (error: unknown) => message.error(error instanceof Error ? error.message : String(error)),
    },
  );

  function onSelectCollection(nextCollectionName: string | undefined) {
    setSelectedCollectionName(nextCollectionName);
    setName('');
    setNameTouched(false);
    setFields([]);
    setColumnOrders({});
    setUnique(false);
    const target = collectionList.find((item) => item.name === nextCollectionName);
    if (target?.tableName) {
      loadIndexes(target.tableName);
    }
  }

  function onColumnsChange(nextColumns: string[]) {
    setFields(nextColumns);
    setColumnOrders((prev) => {
      const updated: Record<string, 'ASC' | 'DESC'> = {};
      for (const col of nextColumns) {
        updated[col] = prev[col] ?? 'ASC';
      }
      return updated;
    });
  }

  if (!isSqlSupported) {
    return (
      <Alert type="info" showIcon message={t('SQL Index DDL management is only available for SQL data sources.')} />
    );
  }

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('Indexes')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="inline">
            <Form.Item label={t('Select a collection')} htmlFor="dpm-indexes-collection">
              <Select
                id="dpm-indexes-collection"
                style={{ minWidth: 320 }}
                showSearch
                allowClear
                optionFilterProp="label"
                placeholder={t('Select a collection')}
                value={selectedCollectionName}
                onChange={onSelectCollection}
                options={collectionList.map((item) => ({
                  value: item.name,
                  label: `${item.title} (${item.tableName})`,
                }))}
              />
            </Form.Item>
            {selectedTableName ? (
              <Form.Item>
                <Button htmlType="button" loading={loading} onClick={() => loadIndexes(selectedTableName)}>
                  {t('Refresh')}
                </Button>
              </Form.Item>
            ) : null}
          </Form>

          <div tabIndex={0} role="region" aria-label={t('Indexes')} style={{ overflowX: 'auto' }}>
            <Table<IndexInfo>
              rowKey="name"
              size="small"
              loading={loading}
              scroll={{ x: 'max-content' }}
              dataSource={selectedTableName ? indexes?.indexes ?? [] : []}
              columns={[
                { title: t('Index name'), dataIndex: 'name', key: 'name' },
                {
                  title: t('Columns'),
                  dataIndex: 'fields',
                  key: 'fields',
                  render: (value: unknown) =>
                    Array.isArray(value)
                      ? value
                          .map((entry) => formatIndexField(entry))
                          .filter(Boolean)
                          .join(', ')
                      : formatIndexField(value),
                },
                {
                  title: t('Unique'),
                  dataIndex: 'unique',
                  key: 'unique',
                  render: (value: boolean, record) =>
                    record.primary ? (
                      <Tag color="purple">{t('Primary key')}</Tag>
                    ) : value ? (
                      <Tag color="green">{t('Yes')}</Tag>
                    ) : (
                      t('No')
                    ),
                },
                {
                  title: t('Actions'),
                  key: 'action',
                  render: (_, record) =>
                    record.primary ? (
                      <Tag>{t('Protected')}</Tag>
                    ) : (
                      <Popconfirm title={t('Remove this index?')} onConfirm={() => removeIndex(record.name)}>
                        <Button
                          danger
                          size="small"
                          htmlType="button"
                          loading={removing}
                          aria-label={`${t('Remove index')} ${record.name}`}
                        >
                          {t('Remove index')}
                        </Button>
                      </Popconfirm>
                    ),
                },
              ]}
            />
          </div>
        </Space>
      </Card>

      <Card title={t('Add index')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="vertical">
            <Space wrap align="end" size="middle">
              <Form.Item label={t('Columns')} htmlFor="dpm-index-columns" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-index-columns"
                  mode={columnOptions.length > 0 ? 'multiple' : 'tags'}
                  style={{ minWidth: 320 }}
                  showSearch
                  allowClear
                  disabled={!selectedTableName}
                  optionFilterProp="label"
                  placeholder={t('Select columns')}
                  value={fields}
                  onChange={onColumnsChange}
                  options={columnOptions}
                />
              </Form.Item>

              <Form.Item label={t('Index name')} htmlFor="dpm-index-name" style={{ marginBottom: 0 }}>
                <Input
                  id="dpm-index-name"
                  style={{ width: 260 }}
                  disabled={!selectedTableName}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={name}
                  onChange={(event) => {
                    setNameTouched(true);
                    setName(event.target.value);
                  }}
                />
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Checkbox
                  disabled={!selectedTableName}
                  checked={unique}
                  onChange={(event) => setUnique(event.target.checked)}
                >
                  {t('Unique')}
                </Checkbox>
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Button
                  type="primary"
                  htmlType="button"
                  loading={adding}
                  disabled={!selectedTableName || !name.trim() || !fields.length}
                  onClick={() => addIndex()}
                >
                  {t('Add index')}
                </Button>
              </Form.Item>
            </Space>
          </Form>

          {fields.length > 0 ? (
            <Space wrap>
              {fields.map((col) => (
                <Space key={col} size="small">
                  <Tag>{col}</Tag>
                  <Select
                    size="small"
                    aria-label={`${col} ${t('Sort direction')}`}
                    style={{ width: 88 }}
                    value={columnOrders[col] ?? 'ASC'}
                    onChange={(order: 'ASC' | 'DESC') => setColumnOrders((prev) => ({ ...prev, [col]: order }))}
                    options={[
                      { value: 'ASC', label: 'ASC' },
                      { value: 'DESC', label: 'DESC' },
                    ]}
                  />
                </Space>
              ))}
            </Space>
          ) : null}
        </Space>
      </Card>
    </Space>
  );
}
