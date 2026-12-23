// SPDX-License-Identifier: Apache-2.0

import { useApp } from '@nocobase/client';
import { getModernClientPrefix } from '@nocobase/client-v2';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { getModernAppUrl } from './modernAppUrl';

export function NextAppModernRedirect() {
  const app = useApp();
  const { pathname, search, hash } = useLocation();

  useEffect(() => {
    const url = getModernAppUrl({
      publicPath: app.getPublicPath(),
      basename: app.router.getBasename(),
      prefix: getModernClientPrefix(),
      pathname,
    });
    window.location.replace(`${url}${search}${hash}`);
  }, [app, pathname, search, hash]);

  return null;
}
