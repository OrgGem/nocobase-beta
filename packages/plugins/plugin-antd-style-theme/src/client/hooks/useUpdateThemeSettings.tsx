/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp, useCurrentUserContext } from '@nocobase/client-v2';
import { useFlowEngine } from '@nocobase/flow-engine';
import { error } from '@nocobase/utils/client';
import { useCallback } from 'react';
import {
  dispatchThemeRefresh,
  invalidateThemesCache,
  setUserThemeIdInMemory,
  updateUserTheme,
} from '../../client-v2/themeApi';
import type { ThemeId } from '../../types';

export function useUpdateThemeSettings() {
  const app = useApp();
  const api = app.apiClient;
  const currentUser = useCurrentUserContext();
  const flowEngine = useFlowEngine({ throwError: false });

  const updateUserThemeSettings = useCallback(
    async (themeId: ThemeId | null) => {
      try {
        const v2User = currentUser?.data?.data;
        const engineUser = flowEngine?.context?.user ?? app?.flowEngine?.context?.user;
        setUserThemeIdInMemory(v2User, themeId);
        setUserThemeIdInMemory(engineUser, themeId);
        invalidateThemesCache(api);
        await updateUserTheme(api, themeId);
        dispatchThemeRefresh({ themeId });
      } catch (err) {
        error(err);
      }
    },
    [api, app?.flowEngine?.context?.user, currentUser?.data?.data, flowEngine?.context?.user],
  );

  return { updateUserThemeSettings };
}
