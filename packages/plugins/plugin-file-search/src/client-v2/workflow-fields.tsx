/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import { NAMESPACE } from '../shared/workflow';
export default function WorkflowFields() {
  const { t } = useTranslation(NAMESPACE);
  return (
    <Alert
      type="info"
      showIcon
      message={t('This node processes the request that triggered this workflow. No configuration is required.')}
    />
  );
}
