// SPDX-License-Identifier: Apache-2.0

import { useEffect } from 'react';
import { useApp } from '@nocobase/client-v2';

export default function LegacyClusterRedirect() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const search = typeof window !== 'undefined' ? window.location.search : '';
    if (search) {
      app?.router?.navigate?.(`/admin/settings/infrastructure/cluster${search}`, { replace: true });
      return;
    }
    const match = pathname.match(/\/plugin-cluster-manager\/([^/?#]+)/);
    const sub = match?.[1] ? `?sub=${encodeURIComponent(match[1])}` : '';
    app?.router?.navigate?.(`/admin/settings/infrastructure/cluster${sub}`, { replace: true });
  }, [app]);
  return null;
}
