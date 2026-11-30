// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Form, Input, Select, Space, Table, Tag } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchStatistics,
  formatCellValue,
  getRowKey,
  runSql,
  unwrapResponse,
  unwrapRowsResponse,
  type CollectionSummary,
  type OverviewStatisticsResult,
  type SqlRunMeta,
} from '../api/database-plus';
import { useT } from '../locale';

interface Row {
  [key: string]: unknown;
}

interface SqlConsolePaneProps {
  dataSource?: string;
  collections?: CollectionSummary[];
  initialSql?: string;
  isSqlSupported?: boolean;
}

const SQL_LIMIT_OPTIONS = [20, 50, 100, 200];

function quoteSqlIdentifier(identifier: string): string {
  if (/^[a-z_][a-z0-9_]*$/.test(identifier)) return identifier;
  return `"${identifier.replace(/"/g, '""')}"`;
}

export default function SqlConsolePane({
  dataSource = 'main',
  collections,
  initialSql,
  isSqlSupported = true,
}: SqlConsolePaneProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [helperCollection, setHelperCollection] = useState<string>();
  const [helperColumns, setHelperColumns] = useState<string[]>([]);
  const [limit, setLimit] = useState<number>(100);
  const [sql, setSql] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [meta, setMeta] = useState<SqlRunMeta>();
  const [error, setError] = useState<string>();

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

  useEffect(() => {
    setHelperCollection(undefined);
    setHelperColumns([]);
    setRows([]);
    setMeta(undefined);
    setError(undefined);
  }, [dataSource]);

  useEffect(() => {
    if (initialSql) {
      setSql(initialSql);
    }
  }, [initialSql]);

  const selectedSummary = useMemo(
    () => collectionList.find((item) => item.name === helperCollection),
    [collectionList, helperCollection],
  );

  const columnOptions = useMemo(
    () =>
      (selectedSummary?.columns ?? []).map((col) => ({
        value: col.name,
        label: `${col.title} (${col.name}) — ${col.type}`,
      })),
    [selectedSummary],
  );

  const { run, loading } = useRequest(
    async (query: string, rowLimit: number) =>
      unwrapRowsResponse<Row, SqlRunMeta>(await runSql(api, query, { limit: rowLimit, dataSource })),
    {
      manual: true,
      onSuccess: (result) => {
        setError(undefined);
        setRows(Array.isArray(result.rows) ? result.rows : []);
        setMeta(result.meta);
      },
      onError: (err: unknown) => {
        setRows([]);
        setMeta(undefined);
        setError(err instanceof Error ? err.message : String(err));
      },
    },
  );

  function insertSelectTemplate() {
    if (!selectedSummary) return;
    const cols = helperColumns.length > 0 ? helperColumns.map(quoteSqlIdentifier).join(', ') : '*';
    const table = quoteSqlIdentifier(selectedSummary.tableName);
    setSql(`SELECT ${cols} FROM ${table} LIMIT ${limit}`);
  }

  const columns = useMemo(
    () =>
      rows.length
        ? Object.keys(rows[0]).map((key) => ({
            title: key,
            dataIndex: key,
            key,
            ellipsis: true,
            render: (value: unknown) => formatCellValue(value),
          }))
        : [],
    [rows],
  );

  if (!isSqlSupported) {
    return (
      <Alert
        type="info"
        showIcon
        message={t(
          'Raw SQL Console is only available for SQL data sources. Switch to Statistics, Aggregate, or Logs & Audit for this non-SQL data source.',
        )}
      />
    );
  }

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('SQL Console')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="vertical">
            <Space wrap align="end" size="middle" style={{ marginBottom: 12 }}>
              <Form.Item label={t('Select a collection')} htmlFor="dpm-sql-collection" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-sql-collection"
                  style={{ minWidth: 240 }}
                  showSearch
                  allowClear
                  optionFilterProp="label"
                  placeholder={t('Select a collection')}
                  value={helperCollection}
                  onChange={(nextCol: string | undefined) => {
                    setHelperCollection(nextCol);
                    setHelperColumns([]);
                  }}
                  options={collectionList.map((item) => ({
                    value: item.name,
                    label: `${item.title} (${item.tableName})`,
                  }))}
                />
              </Form.Item>

              <Form.Item label={t('Columns')} htmlFor="dpm-sql-columns" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-sql-columns"
                  mode="multiple"
                  style={{ minWidth: 260 }}
                  showSearch
                  allowClear
                  disabled={!helperCollection}
                  optionFilterProp="label"
                  placeholder={t('All columns (*)')}
                  value={helperColumns}
                  onChange={setHelperColumns}
                  options={columnOptions}
                />
              </Form.Item>

              <Form.Item label={t('Limit')} htmlFor="dpm-sql-limit" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-sql-limit"
                  style={{ width: 100 }}
                  value={limit}
                  onChange={setLimit}
                  options={SQL_LIMIT_OPTIONS.map((n) => ({ value: n, label: String(n) }))}
                />
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Button htmlType="button" disabled={!selectedSummary} onClick={insertSelectTemplate}>
                  {t('Insert SELECT template')}
                </Button>
              </Form.Item>
            </Space>

            <Form.Item label={t('SQL query')} htmlFor="dpm-sql-editor" style={{ marginBottom: 12 }}>
              <Input.TextArea
                id="dpm-sql-editor"
                rows={4}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={sql}
                onChange={(event) => setSql(event.target.value)}
                placeholder="SELECT * FROM users LIMIT 10"
              />
            </Form.Item>

            <Space>
              <Button
                type="primary"
                htmlType="button"
                loading={loading}
                disabled={!sql.trim()}
                onClick={() => run(sql, limit)}
              >
                {t('Run query')}
              </Button>
              <Button
                htmlType="button"
                disabled={!sql && !rows.length}
                onClick={() => {
                  setSql('');
                  setRows([]);
                  setMeta(undefined);
                  setError(undefined);
                }}
              >
                {t('Clear')}
              </Button>
            </Space>
          </Form>
        </Space>
      </Card>

      {error ? <Alert role="alert" type="error" message={error} showIcon /> : null}
      {meta?.truncated ? (
        <Alert
          type="info"
          message={t('Results reached the row limit ({{limit}}). Refine your query or adjust LIMIT.', {
            limit: meta.limit ?? limit,
          })}
          showIcon
        />
      ) : null}

      <Card
        title={t('Results')}
        size="small"
        extra={
          meta ? (
            <Tag color="blue">{`${t('Row count')}: ${meta.rowCount ?? rows.length} / ${meta.limit ?? limit}`}</Tag>
          ) : null
        }
      >
        <div tabIndex={0} role="region" aria-label={t('Results')} style={{ overflowX: 'auto' }}>
          <Table<Row>
            rowKey={getRowKey}
            size="small"
            scroll={{ x: 'max-content' }}
            dataSource={rows}
            columns={columns}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
          />
        </div>
      </Card>
    </Space>
  );
}
