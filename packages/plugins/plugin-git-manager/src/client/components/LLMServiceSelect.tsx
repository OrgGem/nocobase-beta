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

interface LLMServiceOption {
  llmService: string;
  llmServiceTitle: string;
}

export const LLMServiceSelect: React.FC<{
  id?: string;
  value?: string | null;
  onChange?: (value: string | undefined) => void;
  allowClear?: boolean;
  size?: 'small' | 'middle' | 'large';
  style?: React.CSSProperties;
  placeholder?: string;
}> = ({ id, value, onChange, allowClear = true, size, style, placeholder }) => {
  const api = useApp().apiClient;
  const [services, setServices] = useState<LLMServiceOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .request({ url: 'ai:listAllEnabledModels' })
      .then((res) => {
        if (cancelled) return;
        const list = res?.data?.data || [];
        setServices(Array.isArray(list) ? list : []);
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
      placeholder={placeholder || 'Select LLM Service'}
      options={services.map((s) => ({
        value: s.llmService,
        label: s.llmServiceTitle || s.llmService,
      }))}
      showSearch
      optionFilterProp="label"
    />
  );
};
