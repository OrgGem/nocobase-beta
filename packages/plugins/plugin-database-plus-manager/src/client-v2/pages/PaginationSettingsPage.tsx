// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { Alert, Button, Card, Form, Select, Space, Table, Tag, Typography, message } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchStatistics,
  formatCellValue,
  getRowKey,
  unwrapResponse,
  type CollectionSummary,
  type OverviewStatisticsResult,
  type PaginationMode,
  type PaginationSettingsData,
} from '../api/database-plus';
import { createCursorPager, fetchCursorPage, type CursorPage } from '../api/pagination';
import { useT } from '../locale';

const { Text } = Typography;

const LIMIT_OPTIONS = [10, 20, 50, 100, 200];

interface PaginationSettingsProps {
  dataSource?: string;
  collections?: CollectionSummary[];
  isSqlSupported?: boolean;
}

interface RowRecord {
  [key: string]: unknown;
}

export default function PaginationSettingsPage({
  dataSource = 'main',
  collections,
  isSqlSupported = true,
}: PaginationSettingsProps) {
  const ctx = useFlowContext();
  const t = useT();
  const [form] = Form.useForm<{ paginationMode: PaginationMode; defaultLimit?: number }>();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [hasExtendedSettings, setHasExtendedSettings] = useState(false);
  const [collectionModes, setCollectionModes] = useState<Record<string, PaginationMode>>({});
  const [overrideCollection, setOverrideCollection] = useState<string>();
  const [overrideMode, setOverrideMode] = useState<PaginationMode>('cursor');

  const [lazyCollections, setLazyCollections] = useState<CollectionSummary[]>([]);
  const [loadingLazy, setLoadingLazy] = useState(false);

  const [playCollection, setPlayCollection] = useState<string>();
  const [playMode, setPlayMode] = useState<'cursor' | 'keyset'>('cursor');
  const [playSortField, setPlaySortField] = useState<string>();
  const [playSortDir, setPlaySortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [playFields, setPlayFields] = useState<string[]>([]);
  const [playLimit, setPlayLimit] = useState<number>(10);
  const [playPage, setPlayPage] = useState<CursorPage<RowRecord>>();
  const [playLoading, setPlayLoading] = useState(false);
  const [playError, setPlayError] = useState<string>();
  const pagerRef = useRef<ReturnType<typeof createCursorPager<RowRecord>> | null>(null);

  const availableCollections = collections ?? lazyCollections;

  useEffect(() => {
    async function loadSettings() {
      setLoading(true);
      try {
        const response = await ctx.api.request({ url: 'databasePlusManager:getSettings', method: 'get' });
        const data = unwrapResponse<PaginationSettingsData>(response);
        form.setFieldsValue({
          paginationMode: data?.paginationMode ?? 'offset',
          ...(typeof data?.defaultLimit === 'number' ? { defaultLimit: data.defaultLimit } : {}),
        });
        if (
          typeof data?.defaultLimit === 'number' ||
          (data?.collectionModes && Object.keys(data.collectionModes).length > 0)
        ) {
          setHasExtendedSettings(true);
        }
        if (data?.collectionModes) {
          setCollectionModes(data.collectionModes);
        }
      } catch (reason: unknown) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setLoading(false);
      }
    }

    loadSettings();
  }, [ctx.api, form]);

  async function ensureCollectionsLoaded(open: boolean) {
    if (!open || collections !== undefined || lazyCollections.length > 0 || loadingLazy) return;
    setLoadingLazy(true);
    try {
      const result = unwrapResponse<OverviewStatisticsResult>(await fetchStatistics(ctx.api, '', { dataSource }));
      setLazyCollections(result?.collections ?? []);
    } catch {
      setLazyCollections([]);
    } finally {
      setLoadingLazy(false);
    }
  }

  async function save() {
    const values = await form.validateFields();
    setSaving(true);
    setSaveError(undefined);
    try {
      const payload: PaginationSettingsData = {
        paginationMode: values.paginationMode,
        ...(hasExtendedSettings || values.defaultLimit !== undefined
          ? { defaultLimit: values.defaultLimit ?? 50 }
          : {}),
        ...(hasExtendedSettings || Object.keys(collectionModes).length > 0 ? { collectionModes } : {}),
      };
      await ctx.api.request({ url: 'databasePlusManager:saveSettings', method: 'post', data: payload });
      message.success(t('Pagination settings saved'));
    } catch (reason: unknown) {
      const msg = reason instanceof Error ? reason.message : String(reason);
      setSaveError(msg);
      message.error(msg);
    } finally {
      setSaving(false);
    }
  }

  function addOverride() {
    if (!overrideCollection) return;
    setHasExtendedSettings(true);
    const scopedKey = dataSource && dataSource !== 'main' ? `${dataSource}:${overrideCollection}` : overrideCollection;
    setCollectionModes((prev) => ({ ...prev, [scopedKey]: overrideMode }));
    setOverrideCollection(undefined);
  }

  function removeOverride(colName: string) {
    setHasExtendedSettings(true);
    setCollectionModes((prev) => {
      const next = { ...prev };
      delete next[colName];
      return next;
    });
  }

  const modeOptions = useMemo(
    () => [
      { value: 'offset' as const, label: t('Default offset (compatible)') },
      { value: 'keyset' as const, label: t('Keyset (opt-in API)') },
      { value: 'cursor' as const, label: t('Cursor (opt-in API)') },
    ],
    [t],
  );

  const collectionOptions = useMemo(
    () =>
      availableCollections.map((item) => ({
        value: item.name,
        label: `${item.title} (${item.name})`,
      })),
    [availableCollections],
  );

  const selectedPlaySummary = useMemo(
    () => availableCollections.find((item) => item.name === playCollection),
    [availableCollections, playCollection],
  );

  const scalarFieldOptions = useMemo(
    () =>
      (selectedPlaySummary?.fields ?? [])
        .filter((f) => !f.isAssociation)
        .map((f) => ({
          value: f.name,
          label: `${f.title} (${f.name}) — ${f.type}`,
        })),
    [selectedPlaySummary],
  );

  function handleSelectPlayCollection(nextCol: string | undefined) {
    setPlayCollection(nextCol);
    const found = availableCollections.find((c) => c.name === nextCol);
    setPlaySortField(found?.primaryKey || undefined);
    setPlayFields([]);
    setPlayPage(undefined);
    setPlayError(undefined);
    pagerRef.current = null;
  }

  function buildPlaygroundPager() {
    if (!playCollection) return null;
    const sortToken = playSortField ? `${playSortDir === 'DESC' ? '-' : ''}${playSortField}` : undefined;
    return createCursorPager<RowRecord>((params) => fetchCursorPage<RowRecord>(ctx.api, params), {
      collection: playCollection,
      ...(dataSource !== 'main' ? { dataSource } : {}),
      mode: playMode,
      limit: playLimit,
      ...(sortToken ? { sort: [sortToken] } : {}),
      ...(playFields.length > 0 ? { fields: playFields } : {}),
    });
  }

  async function runFirstPage() {
    const pager = buildPlaygroundPager();
    if (!pager) return;
    pagerRef.current = pager;
    setPlayLoading(true);
    setPlayError(undefined);
    try {
      const result = await pager.next();
      setPlayPage(result);
    } catch (err: unknown) {
      setPlayError(err instanceof Error ? err.message : String(err));
      setPlayPage(undefined);
    } finally {
      setPlayLoading(false);
    }
  }

  async function runNextPage() {
    if (!pagerRef.current) return;
    setPlayLoading(true);
    setPlayError(undefined);
    try {
      const result = await pagerRef.current.next();
      setPlayPage(result);
    } catch (err: unknown) {
      setPlayError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlayLoading(false);
    }
  }

  async function resetPlayground() {
    if (pagerRef.current) {
      await pagerRef.current.reset();
    }
    setPlayPage(undefined);
    setPlayError(undefined);
  }

  const playColumns = useMemo(() => {
    const rows = playPage?.rows ?? [];
    if (!rows.length) return [];
    return Object.keys(rows[0]).map((key) => ({
      title: key,
      dataIndex: key,
      key,
      ellipsis: true,
      render: (value: unknown) => formatCellValue(value),
    }));
  }, [playPage]);

  if (!isSqlSupported) {
    return (
      <Alert
        type="info"
        showIcon
        message={t('Keyset and Cursor SQL pagination overrides apply to SQL data sources.')}
      />
    );
  }

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('Pagination')} loading={loading}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {error ? <Alert role="alert" type="error" message={error} showIcon /> : null}
          {saveError ? <Alert role="alert" type="error" message={saveError} showIcon /> : null}

          <Form form={form} layout="vertical" initialValues={{ paginationMode: 'offset' }} style={{ maxWidth: 680 }}>
            <Form.Item name="paginationMode" label={t('Default pagination mode')} rules={[{ required: true }]}>
              <Select options={modeOptions} />
            </Form.Item>

            <Form.Item name="defaultLimit" label={t('Default page size')}>
              <Select
                allowClear
                placeholder="50"
                onChange={() => setHasExtendedSettings(true)}
                options={LIMIT_OPTIONS.map((size) => ({ value: size, label: String(size) }))}
              />
            </Form.Item>

            <Form.Item label={t('Collection pagination overrides')}>
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                <Space wrap>
                  <Select
                    aria-label={t('Select a collection')}
                    style={{ minWidth: 240 }}
                    showSearch
                    allowClear
                    loading={loadingLazy}
                    optionFilterProp="label"
                    placeholder={t('Select a collection')}
                    value={overrideCollection}
                    onChange={setOverrideCollection}
                    onDropdownVisibleChange={ensureCollectionsLoaded}
                    options={collectionOptions}
                  />
                  <Select
                    aria-label={t('Pagination mode')}
                    style={{ minWidth: 210 }}
                    value={overrideMode}
                    onChange={setOverrideMode}
                    options={modeOptions}
                  />
                  <Button htmlType="button" disabled={!overrideCollection} onClick={addOverride}>
                    {t('Add override')}
                  </Button>
                </Space>

                {Object.keys(collectionModes).length > 0 ? (
                  <div>
                    {Object.entries(collectionModes).map(([colName, colMode]) => (
                      <Tag
                        key={colName}
                        closable
                        onClose={(e) => {
                          e.preventDefault();
                          removeOverride(colName);
                        }}
                        style={{ marginBottom: 4 }}
                      >
                        {`${colName}: ${colMode}`}
                      </Tag>
                    ))}
                  </div>
                ) : null}
              </Space>
            </Form.Item>

            <Button
              type="primary"
              htmlType="button"
              loading={saving}
              disabled={loading || Boolean(error)}
              onClick={save}
            >
              {t('Save')}
            </Button>
          </Form>
        </Space>
      </Card>

      <Card title={t('Cursor / Keyset Playground')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="vertical">
            <Space wrap align="end" size="middle">
              <Form.Item label={t('Collections')} htmlFor="dpm-play-collection" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-collection"
                  style={{ minWidth: 230 }}
                  showSearch
                  allowClear
                  loading={loadingLazy}
                  optionFilterProp="label"
                  placeholder={t('Select a collection')}
                  value={playCollection}
                  onChange={handleSelectPlayCollection}
                  onDropdownVisibleChange={ensureCollectionsLoaded}
                  options={collectionOptions}
                />
              </Form.Item>

              <Form.Item label={t('Pagination mode')} htmlFor="dpm-play-mode" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-mode"
                  style={{ minWidth: 160 }}
                  value={playMode}
                  onChange={(val: 'cursor' | 'keyset') => {
                    setPlayMode(val);
                    pagerRef.current = null;
                  }}
                  options={[
                    { value: 'cursor', label: t('Cursor (opt-in API)') },
                    { value: 'keyset', label: t('Keyset (opt-in API)') },
                  ]}
                />
              </Form.Item>

              <Form.Item label={t('Sort field')} htmlFor="dpm-play-sort" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-sort"
                  style={{ minWidth: 200 }}
                  showSearch
                  allowClear
                  disabled={!playCollection}
                  optionFilterProp="label"
                  placeholder={t('Select sort field')}
                  value={playSortField}
                  onChange={setPlaySortField}
                  options={scalarFieldOptions}
                />
              </Form.Item>

              <Form.Item label={t('Sort direction')} htmlFor="dpm-play-dir" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-dir"
                  style={{ width: 110 }}
                  value={playSortDir}
                  onChange={setPlaySortDir}
                  options={[
                    { value: 'ASC', label: 'ASC' },
                    { value: 'DESC', label: 'DESC' },
                  ]}
                />
              </Form.Item>

              <Form.Item label={t('Fields')} htmlFor="dpm-play-fields" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-fields"
                  mode="multiple"
                  style={{ minWidth: 240 }}
                  showSearch
                  allowClear
                  disabled={!playCollection}
                  optionFilterProp="label"
                  placeholder={t('All fields')}
                  value={playFields}
                  onChange={setPlayFields}
                  options={scalarFieldOptions}
                />
              </Form.Item>

              <Form.Item label={t('Limit')} htmlFor="dpm-play-limit" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-play-limit"
                  style={{ width: 96 }}
                  value={playLimit}
                  onChange={setPlayLimit}
                  options={[5, 10, 20, 50, 100].map((n) => ({ value: n, label: String(n) }))}
                />
              </Form.Item>
            </Space>
          </Form>

          <Space wrap>
            <Button
              type="primary"
              htmlType="button"
              loading={playLoading}
              disabled={!playCollection}
              onClick={runFirstPage}
            >
              {t('Load first page')}
            </Button>
            <Button htmlType="button" loading={playLoading} disabled={!playPage?.hasNext} onClick={runNextPage}>
              {t('Next page')}
            </Button>
            <Button htmlType="button" disabled={!playPage} onClick={resetPlayground}>
              {t('Reset')}
            </Button>
          </Space>

          {playError ? <Alert role="alert" type="error" message={playError} showIcon /> : null}

          {playPage ? (
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Space wrap>
                <Tag color="blue">{`${t('Mode')}: ${playPage.mode}`}</Tag>
                <Tag>{`${t('Sort')}: ${playPage.sort.join(', ')}`}</Tag>
                <Tag color={playPage.hasNext ? 'green' : 'default'}>
                  {`${t('Has next page')}: ${playPage.hasNext ? t('Yes') : t('No')}`}
                </Tag>
                {playPage.seekValues ? <Text code>{`seekValues: ${JSON.stringify(playPage.seekValues)}`}</Text> : null}
              </Space>

              <div tabIndex={0} role="region" aria-label={t('Results')} style={{ overflowX: 'auto' }}>
                <Table<RowRecord>
                  rowKey={getRowKey}
                  size="small"
                  scroll={{ x: 'max-content' }}
                  dataSource={playPage.rows}
                  columns={playColumns}
                  pagination={false}
                />
              </div>
            </Space>
          ) : null}
        </Space>
      </Card>
    </Space>
  );
}
