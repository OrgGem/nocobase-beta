/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useEffect } from 'react';
import { useApp } from '@nocobase/client-v2';

export default function ControlPage() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const sub = pathname.endsWith('/configuration') ? 'configuration' : 'logs';
    app?.router?.navigate?.(`/admin/settings/infrastructure/vector?sub=${sub}`, { replace: true });
  }, [app]);
  return null;
}
