/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client-v2';
import { Select, Tag, type SelectProps } from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import type { EsReportRecord, ID } from '../../shared/types';
import { fetchPublishedReports, type ApiClientLike } from '../api';
import { useT } from '../locale';

export const ReportSelect: React.FC<SelectProps<ID>> = (props) => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient as unknown as ApiClientLike;
  const [reports, setReports] = useState<EsReportRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const loadReports = useCallback(
    async (search?: string) => {
      setLoading(true);
      try {
        const list = await fetchPublishedReports(api, search);
        setReports(list);
      } catch {
        setReports([]);
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  return (
    <Select
      {...props}
      loading={loading}
      showSearch
      allowClear
      placeholder={t('Select report')}
      optionFilterProp="label"
      options={reports.map((report) => ({
        value: report.id,
        label: `${report.title} (${report.visualization.toUpperCase()})`,
        report,
      }))}
      optionRender={(option) => {
        const item = (option.data as { report?: EsReportRecord }).report;
        if (!item) return option.label;
        return (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>{item.title}</span>
            <span>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {item.visualization.toUpperCase()}
              </Tag>
            </span>
          </div>
        );
      }}
    />
  );
};
