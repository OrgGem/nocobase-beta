// SPDX-License-Identifier: Apache-2.0

import React, { useEffect } from 'react';
import { useApp } from '@nocobase/client-v2';

export default function LegacyHaproxyRedirect() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const match = pathname.match(/\/haproxy-dataplane\/([^/?#]+)/);
    const sub = match?.[1] ? `?sub=${encodeURIComponent(match[1])}` : '';
    app?.router?.navigate?.(`/admin/settings/infrastructure/haproxy${sub}`, { replace: true });
  }, [app]);
  return null;
}
