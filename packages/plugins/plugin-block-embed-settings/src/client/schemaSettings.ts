// SPDX-License-Identifier: Apache-2.0

import { useFieldSchema } from '@formily/react';
import { ACLContext, SchemaSettings, useACLContext, useApp, useDesignable } from '@nocobase/client';
import { createElement, type PropsWithChildren } from 'react';
import { useT } from './locale';
import {
  decodeCollectionPath,
  EmbedSettingsCollectionSelect,
  encodeCollectionPath,
} from './EmbedSettingsCollectionSelect';
import { collectEmbeddablePluginTabs, EmbedSettingsPluginSelect } from './EmbedSettingsPluginSelect';
import { EmbedSettingsTabSelect } from './EmbedSettingsTabSelect';
import { pluginRequiresCollection } from './models/EmbedSettingsBlockModel';
import { isPluginSettingsRegistered, resolvePluginSettingsName } from '../shared/pluginSettingsHelpers';

const canClearCollectionSelection = (app: ReturnType<typeof useApp>, pluginName?: string): boolean => {
  if (!pluginName) return true;
  const manager = app?.pluginSettingsManager;
  if (!manager) return false;
  const resolvedName = resolvePluginSettingsName(manager, pluginName);
  if (!isPluginSettingsRegistered(manager, resolvedName)) return false;
  return !pluginRequiresCollection(app, pluginName);
};

export const embedSettingsBlockSettings = new SchemaSettings({
  name: 'blockSettings:embedSettings',
  items: [
    {
      name: 'selectPlugin',
      type: 'modal',
      useComponentProps() {
        const fieldSchema = useFieldSchema();
        const { dn } = useDesignable();
        const app = useApp();
        const acl = useACLContext();
        const t = useT();

        const currentPluginName = fieldSchema?.['x-component-props']?.pluginName || '';
        const currentEnabledTabKeys = fieldSchema?.['x-component-props']?.enabledTabKeys;
        const currentDataSourceName = fieldSchema?.['x-component-props']?.dataSourceName;
        const currentCollectionName = fieldSchema?.['x-component-props']?.collectionName;

        return {
          title: t('Select plugin'),
          ModalContextProvider({ children }: PropsWithChildren) {
            return createElement(ACLContext.Provider, { value: acl }, children);
          },
          schema: {
            type: 'object',
            properties: {
              pluginName: {
                title: t('Select plugin'),
                type: 'string',
                'x-decorator': 'FormItem',
                'x-component': EmbedSettingsPluginSelect,
                'x-component-props': {
                  placeholder: t('Select plugin'),
                },
                default: currentPluginName,
                required: true,
              },
              enabledTabKeys: {
                title: t('Enabled tabs'),
                type: 'array',
                'x-decorator': 'FormItem',
                'x-component': EmbedSettingsTabSelect,
                default: Array.isArray(currentEnabledTabKeys) ? currentEnabledTabKeys : undefined,
              },
              collectionPath: {
                title: t('Collection'),
                type: 'string',
                'x-decorator': 'FormItem',
                'x-component': EmbedSettingsCollectionSelect,
                default: encodeCollectionPath(currentDataSourceName, currentCollectionName),
                'x-reactions': (field) => {
                  const selectedPlugin = field.form.values?.pluginName;
                  const requiresCollection = pluginRequiresCollection(app, selectedPlugin);
                  field.hidden = !requiresCollection;
                  field.required = requiresCollection;
                  if (!requiresCollection && field.value && canClearCollectionSelection(app, selectedPlugin)) {
                    field.setValue(undefined);
                  }
                },
              },
            },
          },
          onSubmit({
            pluginName,
            enabledTabKeys,
            collectionPath,
          }: {
            pluginName: string;
            enabledTabKeys?: string[];
            collectionPath?: string;
          }) {
            const requiresCollection = pluginRequiresCollection(app, pluginName);
            const availableTabKeys = collectEmbeddablePluginTabs(app, pluginName).map((tab) => tab.value);
            const nextEnabledTabKeys = Array.isArray(enabledTabKeys) ? enabledTabKeys : availableTabKeys;
            const { dataSourceName, collectionName } = requiresCollection
              ? decodeCollectionPath(collectionPath)
              : { dataSourceName: undefined, collectionName: undefined };
            const componentProps = {
              ...fieldSchema['x-component-props'],
              pluginName,
              enabledTabKeys: nextEnabledTabKeys,
            };
            if (requiresCollection) {
              componentProps.dataSourceName = dataSourceName;
              componentProps.collectionName = collectionName;
            } else {
              delete componentProps.dataSourceName;
              delete componentProps.collectionName;
            }
            fieldSchema['x-component-props'] = componentProps;
            dn.emit('patch', {
              schema: {
                'x-uid': fieldSchema['x-uid'],
                'x-component-props': componentProps,
              },
            });
            dn.refresh();
          },
        };
      },
    },
    {
      name: 'divider',
      type: 'divider',
    },
    {
      name: 'delete',
      type: 'remove',
      useComponentProps() {
        return {
          removeParentsIfNoChildren: true,
          breakRemoveOn: {
            'x-component': 'Grid',
          },
        };
      },
    },
  ],
});
