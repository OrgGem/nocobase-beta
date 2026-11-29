/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client-v2';
import { Card, Empty } from 'antd';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  ID,
  ReportExecutionResult,
  ReportRuntimeOverrides,
} from '../../shared/types';
import { executeSavedReport, fetchReportMeta, type ApiClientLike } from '../api';
import { useT } from '../locale';
import { ElasticReportRenderer } from './ElasticReportRenderer';

export interface ElasticReportBlockProps {
  reportId?: ID;
  showToolbar?: boolean;
  compact?: boolean;
}

export const ElasticReportBlock: React.FC<ElasticReportBlockProps> = ({
  reportId,
  showToolbar = true,
  compact = false,
}) => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient as unknown as ApiClientLike;
  const apiRef = useRef<ApiClientLike>(api);
  apiRef.current = api;

  const [report, setReport] = useState<EsReportRecord | null>(null);
  const [dataView, setDataView] = useState<EsDataViewRecord | null>(null);
  const [fields, setFields] = useState<EsFieldCapability[]>([]);
  const [result, setResult] = useState<ReportExecutionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqCounter = useRef(0);

  const runWithOverrides = useCallback(
    async (overrides?: ReportRuntimeOverrides) => {
      if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
        return;
      }
      const seq = ++reqCounter.current;
      setLoading(true);
      setError(null);
      try {
        const res = await executeSavedReport(apiRef.current, reportId, overrides);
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
    [reportId],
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
        const [meta, execution] = await Promise.all([
          fetchReportMeta(apiRef.current, reportId),
          executeSavedReport(apiRef.current, reportId),
        ]);
        if (cancelled) return;
        setReport(execution.report ?? meta.report);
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
  }, [reportId]);

  if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
    return (
      <Card size={compact ? 'small' : 'default'}>
        <Empty description={t('Select a saved Elastic Report in block settings to display data')} />
      </Card>
    );
  }

  return (
    <Card
      size={compact ? 'small' : 'default'}
      title={report?.title}
      extra={
        dataView?.indexPattern ? <span style={{ fontSize: 12, opacity: 0.7 }}>{dataView.indexPattern}</span> : undefined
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
