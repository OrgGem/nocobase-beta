/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BlockModel } from '@nocobase/client-v2';
import { escapeT } from '@nocobase/flow-engine';
import React from 'react';
import { EmbedSettingsBlock } from '../EmbedSettingsBlock';
import {
  decodeCollectionPath,
  EmbedSettingsCollectionSelect,
  encodeCollectionPath,
} from '../EmbedSettingsCollectionSelect';
import { EmbedSettingsPluginSelect } from '../EmbedSettingsPluginSelect';
import { EmbedSettingsTabSelect } from '../EmbedSettingsTabSelect';
import { NAMESPACE } from '../locale';
import {
  isPluginSettingsRegistered,
  type PluginSettingsLookupManager,
  resolvePluginSettingsName,
} from '../../shared/pluginSettingsHelpers';
import type { EmbedSettingsBlockProps, EmbedSettingsTabOption, PluginSettingEntry } from '../types';

type ReactionField = {
  form: { values?: { pluginName?: string } };
  hidden?: boolean;
  required?: boolean;
  value?: unknown;
  setValue: (value: unknown) => void;
};

type SettingsManagerHost = {
  pluginSettingsManager?: PluginSettingsLookupManager & {
    get: (name: string, filterAuth?: boolean) => PluginSettingEntry | null | undefined;
    getSetting?: (
      name: string,
    ) =>
      | { embedSettings?: PluginSettingEntry['embedSettings']; children?: Record<string, PluginSettingEntry> }
      | undefined;
  };
};

type SelectPluginStepContext = {
  app?: SettingsManagerHost;
  model: {
    props?: Record<string, unknown>;
    stepParams?: Record<string, Record<string, Record<string, unknown>>>;
    setProps: (props: Record<string, unknown>) => void;
  };
};

const hasRequiresCollection = (setting?: PluginSettingEntry | EmbedSettingsTabOption): boolean => {
  if (!setting) return false;
  const embedMeta = 'embedSettings' in setting ? setting.embedSettings : undefined;
  if (embedMeta?.requiresCollection) return true;
  const tabs = typeof embedMeta?.tabs === 'function' ? embedMeta.tabs(setting as PluginSettingEntry) : embedMeta?.tabs;
  return (
    Array.isArray(tabs) &&
    tabs.some(
      (tab) =>
        Boolean((tab as PluginSettingEntry)?.embedSettings?.requiresCollection) ||
        Boolean((tab as Record<string, unknown>)?.requiresCollection),
    )
  );
};

export const pluginRequiresCollection = (app: SettingsManagerHost | undefined, pluginName?: string): boolean => {
  const manager = app?.pluginSettingsManager;
  const resolvedName = resolvePluginSettingsName(manager, pluginName);
  if (!resolvedName || !isPluginSettingsRegistered(manager, resolvedName) || !manager) return false;
  const setting = manager.get(resolvedName, false) || manager.get(resolvedName);
  if (hasRequiresCollection(setting || undefined)) return true;
  if (Array.isArray(setting?.children) && setting.children.some((child) => hasRequiresCollection(child))) {
    return true;
  }
  const rawSetting = manager.getSetting?.(resolvedName);
  if (hasRequiresCollection(rawSetting as PluginSettingEntry | undefined)) return true;
  return Object.values(rawSetting?.children || {}).some((child) => hasRequiresCollection(child));
};

const canClearCollectionSelection = (app: SettingsManagerHost | undefined, pluginName?: string): boolean => {
  if (!pluginName) return true;
  const manager = app?.pluginSettingsManager;
  if (!manager) return false;
  const resolvedName = resolvePluginSettingsName(manager, pluginName);
  if (!isPluginSettingsRegistered(manager, resolvedName)) return false;
  return !pluginRequiresCollection(app, pluginName);
};

const applySelectPluginStepParams = (ctx: SelectPluginStepContext, params: Record<string, unknown>) => {
  const currentProps = (ctx.model?.props || {}) as EmbedSettingsBlockProps;
  const hasExplicitPlugin = typeof params.pluginName === 'string' && params.pluginName.length > 0;
  const pluginName = hasExplicitPlugin ? params.pluginName : currentProps.pluginName;
  const hasExplicitTabs = Object.prototype.hasOwnProperty.call(params, 'enabledTabKeys');
  const enabledTabKeys = hasExplicitTabs
    ? Array.isArray(params.enabledTabKeys)
      ? params.enabledTabKeys
      : undefined
    : !hasExplicitPlugin && Array.isArray(currentProps.enabledTabKeys)
      ? currentProps.enabledTabKeys
      : undefined;
  const fallbackCollectionPath = !hasExplicitPlugin
    ? encodeCollectionPath(currentProps.dataSourceName, currentProps.collectionName)
    : undefined;
  const effectiveCollectionPath =
    typeof params.collectionPath === 'string' && params.collectionPath.length > 0
      ? params.collectionPath
      : fallbackCollectionPath;
  const shouldUseCollection = Boolean(effectiveCollectionPath) && !canClearCollectionSelection(ctx.app, pluginName);
  const { dataSourceName, collectionName } =
    shouldUseCollection && effectiveCollectionPath
      ? decodeCollectionPath(effectiveCollectionPath)
      : { dataSourceName: undefined, collectionName: undefined };
  if (!shouldUseCollection) {
    const savedStepParams = ctx.model?.stepParams?.embedSettingsBlockSettings?.selectPlugin;
    if (savedStepParams && 'collectionPath' in savedStepParams) {
      delete savedStepParams.collectionPath;
    }
  }
  ctx.model.setProps({
    pluginName,
    enabledTabKeys,
    dataSourceName,
    collectionName,
  });
};

export class EmbedSettingsBlockModel extends BlockModel {
  renderComponent() {
    const stepParams = this.getStepParams?.('embedSettingsBlockSettings', 'selectPlugin') as
      | { pluginName?: string; enabledTabKeys?: string[]; collectionPath?: string }
      | undefined;
    const hasStepPlugin = typeof stepParams?.pluginName === 'string' && stepParams.pluginName.length > 0;
    const pluginName = hasStepPlugin ? stepParams.pluginName : this.props.pluginName;
    const hasStepTabs = Boolean(stepParams && Object.prototype.hasOwnProperty.call(stepParams, 'enabledTabKeys'));
    const enabledTabKeys = hasStepTabs
      ? Array.isArray(stepParams?.enabledTabKeys)
        ? stepParams.enabledTabKeys
        : undefined
      : !hasStepPlugin && Array.isArray(this.props.enabledTabKeys)
        ? this.props.enabledTabKeys
        : Array.isArray(this.props.enabledTabKeys) && this.props.pluginName === pluginName
          ? this.props.enabledTabKeys
          : undefined;
    const allowCollection = !canClearCollectionSelection(
      this.context?.app as SettingsManagerHost | undefined,
      pluginName,
    );
    const stepCollection =
      allowCollection && stepParams?.collectionPath ? decodeCollectionPath(stepParams.collectionPath) : undefined;
    const canUsePropsCollection = !hasStepPlugin || this.props.pluginName === pluginName;
    const dataSourceName = allowCollection
      ? stepCollection?.dataSourceName ?? (canUsePropsCollection ? this.props.dataSourceName : undefined)
      : undefined;
    const collectionName = allowCollection
      ? stepCollection?.collectionName ?? (canUsePropsCollection ? this.props.collectionName : undefined)
      : undefined;
    return React.createElement(EmbedSettingsBlock, { pluginName, enabledTabKeys, dataSourceName, collectionName });
  }
}

EmbedSettingsBlockModel.registerFlow({
  key: 'embedSettingsBlockSettings',
  title: escapeT('Embed settings block setting', { ns: NAMESPACE }),
  steps: {
    selectPlugin: {
      title: escapeT('Select plugin', { ns: NAMESPACE }),
      defaultParams(ctx) {
        const currentProps = (ctx.model?.props || {}) as EmbedSettingsBlockProps;
        const allowCollection = !canClearCollectionSelection(
          ctx.app as SettingsManagerHost | undefined,
          currentProps.pluginName,
        );
        return {
          pluginName: currentProps.pluginName,
          enabledTabKeys: Array.isArray(currentProps.enabledTabKeys) ? currentProps.enabledTabKeys : undefined,
          collectionPath: allowCollection
            ? encodeCollectionPath(currentProps.dataSourceName, currentProps.collectionName)
            : undefined,
        };
      },
      uiSchema(ctx) {
        const t = (key: string) => ctx.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' });
        const currentProps = (ctx.model?.props || {}) as EmbedSettingsBlockProps;
        const allowCollection = !canClearCollectionSelection(
          ctx.app as SettingsManagerHost | undefined,
          currentProps.pluginName,
        );
        return {
          pluginName: {
            title: t('Select plugin'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': EmbedSettingsPluginSelect,
            'x-component-props': {
              placeholder: t('Select plugin'),
            },
            default: currentProps.pluginName,
            required: true,
          },
          enabledTabKeys: {
            title: t('Enabled tabs'),
            type: 'array',
            'x-decorator': 'FormItem',
            'x-component': EmbedSettingsTabSelect,
            default: Array.isArray(currentProps.enabledTabKeys) ? currentProps.enabledTabKeys : undefined,
          },
          collectionPath: {
            title: t('Collection'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': EmbedSettingsCollectionSelect,
            default: allowCollection
              ? encodeCollectionPath(currentProps.dataSourceName, currentProps.collectionName)
              : undefined,
            'x-reactions': (field: ReactionField) => {
              const selectedPlugin = field.form.values?.pluginName;
              const requiresCollection = pluginRequiresCollection(ctx.app, selectedPlugin);
              field.hidden = !requiresCollection;
              field.required = requiresCollection;
              if (!requiresCollection && field.value && canClearCollectionSelection(ctx.app, selectedPlugin)) {
                field.setValue(undefined);
              }
            },
          },
        };
      },
      async beforeParamsSave(ctx, params) {
        if (
          canClearCollectionSelection(
            ctx.app as SettingsManagerHost | undefined,
            typeof params.pluginName === 'string' ? params.pluginName : undefined,
          )
        ) {
          delete params.collectionPath;
        }
        applySelectPluginStepParams(ctx as unknown as SelectPluginStepContext, params as Record<string, unknown>);
      },
      async handler(ctx, params) {
        applySelectPluginStepParams(ctx as unknown as SelectPluginStepContext, params as Record<string, unknown>);
      },
    },
  },
});

EmbedSettingsBlockModel.define({
  label: escapeT('Plugin Settings', { ns: NAMESPACE }),
});
