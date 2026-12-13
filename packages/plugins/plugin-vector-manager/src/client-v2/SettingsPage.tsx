/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { useApp } from '@nocobase/client-v2';
import { VectorConsoleView } from '../shared/VectorConsoleView';

export default function SettingsPage() {
  const app = useApp();
  const viewSetting = app.pluginSettingsManager?.get?.('infrastructure.vector-view');
  const configSetting = app.pluginSettingsManager?.get?.('infrastructure.vector-configure');
  const canView = viewSetting ? viewSetting.isAllow !== false : true;
  const canConfigure = configSetting ? configSetting.isAllow !== false : true;
  return <VectorConsoleView api={app.apiClient} canView={canView} canConfigure={canConfigure} />;
}
