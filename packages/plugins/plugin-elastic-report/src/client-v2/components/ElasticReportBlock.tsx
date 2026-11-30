/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client-v2';
import { Card, Empty, Tag } from 'antd';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  ExportFormat,
  FieldTopValuesResult,
  ID,
  ReportExecutionResult,
  ReportFilterItem,
  ReportRuntimeOverrides,
} from '../../shared/types';
import {
  downloadReportExport,
  executeSavedReport,
  fetchFieldTopValues,
  fetchReportMeta,
  type ApiClientLike,
} from '../api';
import {
  buildRecordContextFilters,
  detectBrowserTimeZone,
  upsertDashboardFilter,
  useDashboardScope,
} from '../bus/DashboardFilterBus';
import { useT } from '../locale';
import { ElasticReportRenderer } from './ElasticReportRenderer';

export interface ElasticReportBlockProps {
  reportId?: ID;
  showToolbar?: boolean;
  compact?: boolean;
  scopeKey?: string;
  subscribeDashboardFilters?: boolean;
  contextRecord?: unknown;
}

export const ElasticReportBlock: React.FC<ElasticReportBlockProps> = ({
  reportId,
  showToolbar = true,
  compact = false,
  scopeKey,
  subscribeDashboardFilters = true,
  contextRecord,
}) => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient as unknown as ApiClientLike;
  const apiRef = useRef<ApiClientLike>(api);
  apiRef.current = api;

  const activeScopeKey = subscribeDashboardFilters && scopeKey ? scopeKey : null;
  const sharedState = useDashboardScope(activeScopeKey);

  const [report, setReport] = useState<EsReportRecord | null>(null);
  const [dataView, setDataView] = useState<EsDataViewRecord | null>(null);
  const [fields, setFields] = useState<EsFieldCapability[]>([]);
  const [result, setResult] = useState<ReportExecutionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqCounter = useRef(0);
  const latestLocalOverridesRef = useRef<ReportRuntimeOverrides | undefined>(undefined);
  const browserTimeZone = useMemo(() => detectBrowserTimeZone(), []);

  const contextFilters = useMemo(
    () => buildRecordContextFilters(report?.spec.contextBindings, contextRecord),
    [contextRecord, report?.spec.contextBindings],
  );

  const composeRuntimeOverrides = useCallback(
    (localOverrides?: ReportRuntimeOverrides): ReportRuntimeOverrides => {
      const localQuery =
        localOverrides?.query !== undefined ? localOverrides.query.trim() : (report?.spec.query ?? '').trim();
      const globalQuery = (sharedState.query ?? '').trim();
      let combinedQuery = localQuery;
      if (globalQuery && localQuery) {
        combinedQuery = `(${localQuery}) AND (${globalQuery})`;
      } else if (globalQuery) {
        combinedQuery = globalQuery;
      }

      return {
        ...localOverrides,
        ...(localOverrides?.query !== undefined || globalQuery ? { query: combinedQuery } : {}),
        ...(sharedState.timeRange
          ? { timeRange: sharedState.timeRange }
          : localOverrides?.timeRange
            ? { timeRange: localOverrides.timeRange }
            : {}),
        ...(sharedState.filters.length > 0 ? { sharedFilters: sharedState.filters } : {}),
        ...(contextFilters.length > 0 ? { contextFilters } : {}),
        ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
      };
    },
    [
      browserTimeZone,
      contextFilters,
      report?.spec.query,
      sharedState.filters,
      sharedState.query,
      sharedState.timeRange,
    ],
  );

  const runWithOverrides = useCallback(
    async (localOverrides?: ReportRuntimeOverrides) => {
      if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
        return;
      }
      latestLocalOverridesRef.current = localOverrides;
      const merged = composeRuntimeOverrides(localOverrides);
      const seq = ++reqCounter.current;
      setLoading(true);
      setError(null);
      try {
        const res = await executeSavedReport(apiRef.current, reportId, merged);
        if (seq !== reqCounter.current) return;
        setResult(res.result);
      } catch (err) {
        if (seq !== reqCounter.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === reqCounter.current) {
          setLoading(false);
        }
      }
    },
    [composeRuntimeOverrides, reportId],
  );

  useEffect(() => {
    if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
      setReport(null);
      setDataView(null);
      setFields([]);
      setResult(null);
      setError(null);
      return;
    }

    let cancelled = false;
    const loadInitial = async () => {
      setLoading(true);
      setError(null);
      try {
        const initialOverrides: ReportRuntimeOverrides = {
          ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
        };
        const [meta, execution] = await Promise.all([
          fetchReportMeta(apiRef.current, reportId),
          executeSavedReport(apiRef.current, reportId, initialOverrides),
        ]);
        if (cancelled) return;
        const resolvedReport = execution.report ?? meta.report;
        setReport(resolvedReport);
        setDataView(execution.dataView ?? meta.dataView);
        setFields(meta.fields ?? []);
        setResult(execution.result);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadInitial();
    return () => {
      cancelled = true;
    };
  }, [browserTimeZone, reportId]);

  // Re-run whenever shared dashboard filter bar / cross-filter / record context updates after initial mount
  const appliedSharedStampRef = useRef<string>('');
  useEffect(() => {
    if (!report) return;
    const stamp = JSON.stringify({
      updatedAt: sharedState.updatedAt,
      refreshTick: sharedState.refreshTick,
      ctxFilters: contextFilters,
    });
    if (appliedSharedStampRef.current === '') {
      appliedSharedStampRef.current = stamp;
      if (sharedState.updatedAt === 0 && contextFilters.length === 0) {
        return;
      }
    } else if (appliedSharedStampRef.current === stamp) {
      return;
    }
    appliedSharedStampRef.current = stamp;
    runWithOverrides(latestLocalOverridesRef.current);
  }, [contextFilters, report, runWithOverrides, sharedState.refreshTick, sharedState.updatedAt]);

  const handleCrossFilter = useCallback(
    (item: ReportFilterItem) => {
      if (activeScopeKey) {
        upsertDashboardFilter(activeScopeKey, item);
      }
    },
    [activeScopeKey],
  );

  const handleInspectTopValues = useCallback(
    async (field: string, localOverrides?: ReportRuntimeOverrides): Promise<FieldTopValuesResult> => {
      if (reportId === undefined || reportId === null) {
        return { field, resolvedField: field, totalDocs: 0, buckets: [] };
      }
      return fetchFieldTopValues(apiRef.current, {
        reportId,
        field,
        size: 8,
        overrides: composeRuntimeOverrides(localOverrides),
      });
    },
    [composeRuntimeOverrides, reportId],
  );

  const handleExport = useCallback(
    async (format: ExportFormat, columns?: string[], localOverrides?: ReportRuntimeOverrides) => {
      if (reportId === undefined || reportId === null) return;
      await downloadReportExport(apiRef.current, {
        reportId,
        reportTitle: report?.title,
        format,
        columns,
        overrides: composeRuntimeOverrides(localOverrides),
      });
    },
    [composeRuntimeOverrides, report?.title, reportId],
  );

  if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
    return (
      <Card
        size={compact ? 'small' : 'default'}
        style={{ width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', overflow: 'hidden' }}
      >
        <Empty description={t('Select a saved Elastic Report in block settings to display data')} />
      </Card>
    );
  }

  return (
    <Card
      size={compact ? 'small' : 'default'}
      title={report?.title}
      style={{ width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', overflow: 'hidden' }}
      styles={{ body: { maxWidth: '100%', minWidth: 0, overflowX: 'hidden' } }}
      extra={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, paddingInlineEnd: 2 }}>
          {sharedState.filters.length > 0 && (
            <Tag color="cyan">
              {t('Dashboard filter')}: {sharedState.filters.length}
            </Tag>
          )}
          {dataView?.indexPattern && <span style={{ fontSize: 12, opacity: 0.7 }}>{dataView.indexPattern}</span>}
        </span>
      }
    >
      {report ? (
        <ElasticReportRenderer
          title={report.title}
          spec={report.spec}
          dataView={dataView}
          fields={fields}
          result={result}
          loading={loading}
          error={error}
          showToolbar={showToolbar}
          compact={compact}
          onExecute={(overrides) => {
            runWithOverrides(overrides);
          }}
          onCrossFilter={activeScopeKey ? handleCrossFilter : undefined}
          onInspectTopValues={handleInspectTopValues}
          onExport={report.spec.allowExport !== false ? handleExport : undefined}
        />
      ) : (
        <ElasticReportRenderer
          title={t('Elastic Report')}
          spec={{ visualization: 'table' }}
          result={null}
          loading={loading}
          error={error}
          showToolbar={false}
          compact={compact}
          onExecute={() => undefined}
        />
      )}
    </Card>
  );
};
