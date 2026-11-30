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

export const LLMModelSelect: React.FC<{
  id?: string;
  llmService?: string | null;
  value?: string | null;
  onChange?: (value: string | undefined) => void;
  allowClear?: boolean;
  size?: 'small' | 'middle' | 'large';
  style?: React.CSSProperties;
  placeholder?: string;
}> = ({ id, llmService, value, onChange, allowClear = true, size, style, placeholder }) => {
  const api = useApp().apiClient;
  const [models, setModels] = useState<{ id: string }[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!llmService) {
      setModels([]);
      return;
    }

    setLoading(true);
    api
      .request({ url: 'ai:listModels', params: { llmService } })
      .then((res) => {
        if (cancelled) return;
        const list = res?.data?.data || [];
        setModels(Array.isArray(list) ? list : []);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setModels([]);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, llmService]);

  return (
    <Select
      id={id}
      value={value || undefined}
      onChange={onChange}
      allowClear={allowClear}
      loading={loading}
      size={size}
      style={style}
      placeholder={placeholder || 'Select LLM Model'}
      options={models.map((m) => ({
        value: m.id,
        label: m.id,
      }))}
      showSearch
      optionFilterProp="label"
      disabled={!llmService}
    />
  );
};
