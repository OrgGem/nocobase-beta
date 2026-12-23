// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';

export function NextAppLegacyRedirect() {
  const location = useLocation();
  const pathname = location.pathname.replace(/^\/next-app(?=\/|$)/, '/hub');
  return <Navigate replace to={{ pathname, search: location.search, hash: location.hash }} />;
}
