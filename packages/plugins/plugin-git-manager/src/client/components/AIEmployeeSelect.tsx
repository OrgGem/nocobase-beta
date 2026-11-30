/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useState } from 'react';
import { Select } from 'antd';
import { useApp } from '@nocobase/client-v2';

interface AIEmployeeOption {
  username: string;
  nickname?: string;
  avatar?: string;
}

/**
 * Select dropdown listing AI employees the current user has access to.
 * Calls `aiEmployees:listByUser` from plugin-ai.
 */
export const AIEmployeeSelect: React.FC<{
  id?: string;
  value?: string | null;
  onChange?: (value: string | undefined) => void;
  allowClear?: boolean;
  size?: 'small' | 'middle' | 'large';
  style?: React.CSSProperties;
  placeholder?: string;
}> = ({ id, value, onChange, allowClear = true, size, style, placeholder }) => {
  const api = useApp().apiClient;
  const [employees, setEmployees] = useState<AIEmployeeOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .request({ url: 'aiEmployees:listByUser' })
      .then((res) => {
        if (cancelled) return;
        const list = res?.data?.data || [];
        setEmployees(Array.isArray(list) ? list : []);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <Select
      id={id}
      value={value || undefined}
      onChange={onChange}
      allowClear={allowClear}
      loading={loading}
      size={size}
      style={style}
      placeholder={placeholder || 'Select AI employee'}
      options={employees.map((e) => ({
        value: e.username,
        label: `${e.nickname || e.username} (@${e.username})`,
      }))}
      showSearch
      optionFilterProp="label"
    />
  );
};
