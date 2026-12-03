// SPDX-License-Identifier: Apache-2.0

import { UserCenterSelectItemModel } from '@nocobase/client-v2';
import type { ThemeId } from '../../types';
import {
  dispatchThemeRefresh,
  getEffectiveTheme,
  getUserThemeId,
  listThemes,
  setUserThemeIdInMemory,
  updateUserTheme,
  type ThemeItem,
} from '../themeApi';

export default class AntdStyleThemeUserCenterItemModel extends UserCenterSelectItemModel {
  static itemId = 'theme';
  section = 'preferences' as const;
  sort = 310;
  label = 'Theme';
  private themeIdMap = new Map<string, ThemeId>();
  private themesSnapshot: ThemeItem[] = [];

  async prepare() {
    const items = await listThemes(this.context.api);
    this.themesSnapshot = items;
    const selected = getEffectiveTheme(items, getUserThemeId(this.context.user));
    const optionalItems = items.filter((item) => item.optional && item.config);
    this.themeIdMap.clear();
    for (const item of optionalItems) {
      this.themeIdMap.set(String(item.id), item.id);
    }
    this.label = this.context.t('Theme', { ns: 'plugin-antd-style-theme' });
    this.options = optionalItems.map((item) => ({
      label: this.context.t(item.config?.name || '', { ns: 'plugin-antd-style-theme' }),
      value: String(item.id),
    }));
    this.value = selected ? String(selected.id) : undefined;
    this.ready = this.options.length > 0;
  }

  async onChange(value: string) {
    const rawId = this.themeIdMap.get(value);
    if (rawId === undefined) return;
    this.value = value;
    setUserThemeIdInMemory(this.context.user, rawId);
    dispatchThemeRefresh({
      themeId: rawId,
      themes: this.themesSnapshot.length ? this.themesSnapshot : undefined,
    });
    await updateUserTheme(this.context.api, rawId);
  }
}
