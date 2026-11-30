/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Plugin, useApp } from '@nocobase/client';
import { useTranslation } from 'react-i18next';
import { InteractionView } from '../client-v2/InteractionPage';

function InteractionPage() {
  const app = useApp();
  const { t } = useTranslation('plugin-idp-oidc-provider');
  return <InteractionView api={app.apiClient} appName={app.name} t={t} />;
}

export default class extends Plugin {
  async load() {
    this.router.add('custom-oidc.interaction', {
      path: '/oidc-provider/interaction/:uid',
      Component: InteractionPage,
      skipAuthCheck: true,
    });
  }
}
