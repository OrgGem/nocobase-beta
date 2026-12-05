/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { SettingOutlined } from '@ant-design/icons';
import {
  SchemaInitializerItem,
  SchemaInitializerItemType,
  SchemaInitializerSubMenu,
  useSchemaInitializer,
  useSchemaInitializerItem,
} from '@nocobase/client';
import { useEnabledEmbedSettingsPluginOptions } from './EmbedSettingsPluginSelect';
import { tStr } from './locale';

/**
 * Hook building submenu items for allowed embeddable plugin settings pages.
 */
export const useEmbedSettingsPlugins = (): SchemaInitializerItemType[] => {
  const { loading, options: pluginOptions } = useEnabledEmbedSettingsPluginOptions();

  if (loading) {
    return [
      {
        name: 'loading',
        type: 'item',
        title: tStr('Loading...'),
        disabled: true,
      },
    ];
  }

  if (pluginOptions.length === 0) {
    return [
      {
        name: 'empty',
        type: 'item',
        title: tStr('No allowed plugins enabled'),
        disabled: true,
      },
    ];
  }

  // Use the `useComponentProps` pattern (same as workbench plugin)
  // Each item is a standard `type: 'item'` - NocoBase renders SchemaInitializerItem by default
  return pluginOptions.map((p) => ({
    name: p.value,
    type: 'item' as const,
    icon: 'SettingOutlined',
    useComponentProps: () => {
      const { insert } = useSchemaInitializer();
      return {
        title: p.label,
        onClick: () => {
          insert({
            type: 'void',
            'x-settings': 'blockSettings:embedSettings',
            'x-decorator': 'CardItem',
            'x-decorator-props': {
              name: 'embed-settings',
            },
            'x-component': 'EmbedSettingsBlock',
            'x-component-props': {
              pluginName: p.value,
            },
          });
        },
      };
    },
  }));
};

/**
 * Renders the "Plugin Settings" submenu via SchemaInitializerSubMenu so v1 `useMenuSearch` does not crash on a
 * `type: 'subMenu'` item whose `children` array is dynamically resolved by a hook.
 */
export const EmbedSettingsBlockSubMenu: React.FC = () => {
  const itemConfig = useSchemaInitializerItem<{ name?: string; title?: string; icon?: string | React.ReactNode }>();
  const items = useEmbedSettingsPlugins();

  return (
    <SchemaInitializerSubMenu
      name={itemConfig?.name || 'embedSettings'}
      title={itemConfig?.title || tStr('Plugin Settings')}
      icon={itemConfig?.icon || 'SettingOutlined'}
      items={items}
    />
  );
};

/**
 * Standalone initializer component - inserts a blank EmbedSettingsBlock.
 * User selects plugin via gear icon (schemaSettings modal).
 */
export const EmbedSettingsBlockInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();

  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<SettingOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:embedSettings',
          'x-decorator': 'CardItem',
          'x-decorator-props': {
            name: 'embed-settings',
          },
          'x-component': 'EmbedSettingsBlock',
          'x-component-props': {},
        });
      }}
    />
  );
};
