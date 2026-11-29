/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Tag } from 'antd';
import type { Field } from '@formily/core';
import { useField } from '@formily/react';

const colors: Record<string, string> = {
  draft: 'default',
  building: 'blue',
  completed: 'success',
  error: 'error',
};

export const StatusTag = (props: { value?: string }) => {
  const field = useField<Field>();
  const value = props.value || field.value;
  if (!value) return null;
  return <Tag color={colors[value] || 'default'}>{String(value).toUpperCase()}</Tag>;
};
