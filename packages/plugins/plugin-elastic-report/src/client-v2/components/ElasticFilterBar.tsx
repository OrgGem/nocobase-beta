/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ClearOutlined, ClockCircleOutlined, FilterOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { Button, Card, Input, Select, Space, Tag } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AutoRefreshInterval, ID, ReportTimeRange, TimeRangePreset } from '../../shared/types';
import { fetchFieldTopValues, fetchPublishedReports, type ApiClientLike } from '../api';
import {
  clearDashboardScope,
  patchDashboardScope,
  removeDashboardFilterAt,
  removeDashboardFilterByField,
  triggerDashboardRefresh,
  upsertDashboardFilter,
  useDashboardScope,
} from '../bus/DashboardFilterBus';
import { useT } from '../locale';

export interface ElasticFilterBarProps {
  scopeKey: string;
  referenceReportId?: ID;
  filterFieldsCsv?: string;
  showGlobalKql?: boolean;
  showGlobalTimeRange?: boolean;
}

export const ElasticFilterBar: React.FC<ElasticFilterBarProps> = ({
  scopeKey,
  referenceReportId,
  filterFieldsCsv = '',
  showGlobalKql = true,
  showGlobalTimeRange = true,
}) => {
  const t = useT();
  const app = useApp();
  const apiRef = useRef<ApiClientLike>(app.apiClient as unknown as ApiClientLike);
  apiRef.current = app.apiClient as unknown as ApiClientLike;

  const shared = useDashboardScope(scopeKey);
  const [draftKql, setDraftKql] = useState<string>(shared.query ?? '');
  const [fieldOptionsMap, setFieldOptionsMap] = useState<Record<string, Array<{ label: string; value: string }>>>({});

  useEffect(() => {
    setDraftKql(shared.query ?? '');
  }, [shared.query]);

  const filterFields = useMemo(
    () =>
      filterFieldsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6),
    [filterFieldsCsv],
  );

  useEffect(() => {
    if (filterFields.length === 0) {
      return;
    }
    let cancelled = false;
    const loadTopTerms = async () => {
      let targetReportId: ID | undefined = referenceReportId;
      if (targetReportId === undefined || targetReportId === null || String(targetReportId).trim() === '') {
        try {
          const published = await fetchPublishedReports(apiRef.current);
          targetReportId = published[0]?.id;
        } catch {
          targetReportId = undefined;
        }
      }
      if (targetReportId === undefined || targetReportId === null) {
        return;
      }
      const entries = await Promise.all(
        filterFields.map(async (field) => {
          try {
            const top = await fetchFieldTopValues(apiRef.current, {
              reportId: targetReportId,
              field,
              size: 15,
            });
            return [
              field,
              top.buckets.map((b) => ({
                label: `${b.value} (${b.count})`,
                value: b.value,
              })),
            ] as const;
          } catch {
            return [field, []] as const;
          }
        }),
      );
      if (!cancelled) {
        setFieldOptionsMap(Object.fromEntries(entries));
      }
    };
    loadTopTerms();
    return () => {
      cancelled = true;
    };
  }, [filterFields, referenceReportId]);

  // Global Auto-Refresh timer (pauses automatically when browser tab is hidden)
  useEffect(() => {
    const intervalSec = shared.autoRefreshSec ?? 0;
    if (!intervalSec || intervalSec <= 0) {
      return;
    }
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      triggerDashboardRefresh(scopeKey);
    }, intervalSec * 1000);
    return () => {
      clearInterval(timer);
    };
  }, [scopeKey, shared.autoRefreshSec]);

  const timeRangeOptions: Array<{ label: string; value: TimeRangePreset }> = useMemo(
    () => [
      { label: t('Last 15 minutes'), value: 'last_15m' },
      { label: t('Last 1 hour'), value: 'last_1h' },
      { label: t('Last 24 hours'), value: 'last_24h' },
      { label: t('Last 7 days'), value: 'last_7d' },
      { label: t('Last 30 days'), value: 'last_30d' },
      { label: t('Last 90 days'), value: 'last_90d' },
      { label: t('All time'), value: 'all' },
      { label: t('Custom range'), value: 'custom' },
    ],
    [t],
  );

  const autoRefreshOptions: Array<{ label: string; value: AutoRefreshInterval }> = useMemo(
    () => [
      { label: `${t('Auto refresh')}: ${t('Off')}`, value: 0 },
      { label: '10s', value: 10 },
      { label: '30s', value: 30 },
      { label: '1m', value: 60 },
      { label: '5m', value: 300 },
    ],
    [t],
  );

  const activeTimeRange = shared.timeRange;

  return (
    <Card
      size="small"
      style={{ width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', overflow: 'hidden' }}
    >
      <Space wrap style={{ width: '100%', maxWidth: '100%', justifyContent: 'space-between' }}>
        <Space wrap style={{ maxWidth: '100%' }}>
          {showGlobalKql && (
            <Input
              allowClear
              aria-label={t('KQL / Search Query')}
              placeholder={t('Search KQL, e.g. status >= 500 AND service: "api"')}
              prefix={<SearchOutlined aria-hidden="true" />}
              value={draftKql}
              style={{ width: 280, maxWidth: '100%' }}
              onChange={(e) => {
                const val = e.target.value;
                setDraftKql(val);
                if (val === '' && e.type === 'click') {
                  patchDashboardScope(scopeKey, { query: '' });
                }
              }}
              onPressEnter={() => patchDashboardScope(scopeKey, { query: draftKql })}
            />
          )}

          {showGlobalTimeRange && (
            <>
              <Select
                allowClear
                aria-label={t('Time Field')}
                placeholder={t('Time Field')}
                value={activeTimeRange?.preset}
                options={timeRangeOptions}
                style={{ minWidth: 155 }}
                onChange={(nextPreset: TimeRangePreset | undefined) => {
                  if (!nextPreset) {
                    patchDashboardScope(scopeKey, { timeRange: undefined });
                    return;
                  }
                  const nextRange: ReportTimeRange =
                    nextPreset === 'custom'
                      ? {
                          preset: 'custom',
                          from: activeTimeRange?.from ?? 'now-24h',
                          to: activeTimeRange?.to ?? 'now',
                        }
                      : { preset: nextPreset };
                  patchDashboardScope(scopeKey, { timeRange: nextRange });
                }}
              />
              {activeTimeRange?.preset === 'custom' && (
                <Space.Compact>
                  <Input
                    aria-label={t('From')}
                    placeholder={t('From')}
                    value={activeTimeRange.from ?? ''}
                    style={{ width: 160 }}
                    onChange={(e) =>
                      patchDashboardScope(scopeKey, {
                        timeRange: { ...activeTimeRange, preset: 'custom', from: e.target.value },
                      })
                    }
                  />
                  <Input
                    aria-label={t('To')}
                    placeholder={t('To')}
                    value={activeTimeRange.to ?? ''}
                    style={{ width: 160 }}
                    onChange={(e) =>
                      patchDashboardScope(scopeKey, {
                        timeRange: { ...activeTimeRange, preset: 'custom', to: e.target.value },
                      })
                    }
                  />
                </Space.Compact>
              )}
            </>
          )}

          {filterFields.map((field) => {
            const current = shared.filters.find((f) => f.field === field && f.operator === 'eq');
            const currentVal =
              current?.value !== undefined && !Array.isArray(current.value) ? String(current.value) : undefined;
            return (
              <Select
                key={field}
                allowClear
                showSearch
                aria-label={`${t('Dashboard filter')}: ${field}`}
                placeholder={field}
                value={currentVal}
                options={fieldOptionsMap[field] ?? []}
                style={{ minWidth: 150 }}
                onChange={(val: string | undefined) => {
                  if (!val) {
                    removeDashboardFilterByField(scopeKey, field);
                  } else {
                    upsertDashboardFilter(scopeKey, {
                      field,
                      operator: 'eq',
                      value: val,
                    });
                  }
                }}
              />
            );
          })}
        </Space>

        <Space wrap>
          <Select
            aria-label={t('Auto refresh')}
            suffixIcon={<ClockCircleOutlined />}
            value={shared.autoRefreshSec ?? 0}
            options={autoRefreshOptions}
            style={{ minWidth: 145 }}
            onChange={(sec: AutoRefreshInterval) => patchDashboardScope(scopeKey, { autoRefreshSec: sec })}
          />
          {showGlobalKql && (
            <Button
              type="primary"
              icon={<SearchOutlined aria-hidden="true" />}
              onClick={() => patchDashboardScope(scopeKey, { query: draftKql })}
            >
              {t('Apply')}
            </Button>
          )}
          <Button
            icon={<ReloadOutlined aria-hidden="true" />}
            aria-label={t('Refresh')}
            onClick={() => triggerDashboardRefresh(scopeKey)}
          />
          {(shared.filters.length > 0 || Boolean(shared.query) || Boolean(shared.timeRange)) && (
            <Button
              icon={<ClearOutlined aria-hidden="true" />}
              onClick={() => {
                setDraftKql('');
                clearDashboardScope(scopeKey);
              }}
            >
              {t('Clear dashboard filters')}
            </Button>
          )}
        </Space>
      </Space>

      {shared.filters.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {shared.filters.map((flt, idx) => (
            <Tag
              key={flt.id || `shared-${flt.field}-${idx}`}
              closable
              icon={<FilterOutlined />}
              color="cyan"
              onClose={(e) => {
                e.preventDefault();
                removeDashboardFilterAt(scopeKey, idx);
              }}
            >
              {flt.field} {flt.operator} {Array.isArray(flt.value) ? flt.value.join(', ') : String(flt.value ?? '')}
            </Tag>
          ))}
        </div>
      )}
    </Card>
  );
};
