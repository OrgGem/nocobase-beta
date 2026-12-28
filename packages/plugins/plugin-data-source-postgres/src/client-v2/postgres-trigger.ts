/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Collection, DataSourceManager, FlowEngine } from '@nocobase/flow-engine';
import type { Trigger, UseVariableOptions } from '@nocobase/plugin-workflow/client-v2';
import { useTranslation } from 'react-i18next';
import { DATA_SOURCE_TYPE, NAMESPACE, POSTGRES_TRIGGER } from '../constants';

interface WorkflowPlugin {
  registerTrigger(type: string, trigger: Trigger): void;
  triggers: { get(type: string): Trigger | undefined };
}

export function recordKey(collection: Collection): string | undefined {
  if (collection.hidden || collection.options.sql || collection.template === 'sql') return;
  const keys = collection.filterTargetKey;
  const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : keys;
  if (typeof key === 'string' && collection.getField(key)) return key;
}

export function resolveTarget(manager: DataSourceManager, name: unknown) {
  if (typeof name !== 'string') return;
  const [key, table, extra] = name.split(':');
  if (!key || key === 'main' || !table || extra !== undefined) return;
  const source = manager.getDataSource(key);
  if (source?.options.type !== DATA_SOURCE_TYPE) return;
  const collection = source.getCollection(table);
  if (collection && recordKey(collection)) return collection;
}

export function validTableName(value: unknown) {
  return (
    typeof value === 'string' && !!value.trim() && !value.includes('\0') && new TextEncoder().encode(value).length <= 63
  );
}

const variableLabels = { operation: 'Operation', schema: 'Schema', table: 'Source table' };

function useEventVariables(options?: UseVariableOptions) {
  const { t } = useTranslation(NAMESPACE);
  const { label = 'label', value = 'value' } = options?.fieldNames ?? {};
  return Object.entries(variableLabels).flatMap(([key, title]) => {
    const field = { name: key, type: 'string', interface: 'input' };
    if (
      options?.types?.length &&
      !options.types.some((type) => (typeof type === 'function' ? type(field, {}) : type === 'string'))
    )
      return [];
    return [{ key, [value]: key, [label]: t(title), isLeaf: true, field }];
  });
}

// Resolve the built-in trigger lazily so either plugin can load first. Both workflow designers support these loaders.
export function registerPostgresTrigger({
  pm,
  flowEngine,
}: {
  pm: { get(name: string): unknown };
  flowEngine: FlowEngine;
}) {
  const workflow = (pm.get('workflow') || pm.get('@nocobase/plugin-workflow')) as WorkflowPlugin | undefined;
  if (!workflow?.registerTrigger) return;
  const collectionTrigger = () => workflow.triggers.get('collection');

  workflow.registerTrigger(POSTGRES_TRIGGER, {
    title: `{{t("PostgreSQL collection event", { ns: "${NAMESPACE}" })}}`,
    description: `{{t("Run after an INSERT, UPDATE or DELETE commits in an external PostgreSQL database.", { ns: "${NAMESPACE}" })}}`,
    sync: false,
    createDefaultConfig: () => ({ mode: 3 }),
    PresetFieldsetLoader: () => import('./PostgresTriggerConfig'),
    FieldsetLoader: async () => {
      const { loadEditor } = await import('./PostgresTriggerConfig');
      return loadEditor(flowEngine.context.app.requirejs);
    },
    TriggerFieldsetLoader: async () => {
      const { loadManual } = await import('./PostgresTriggerConfig');
      return loadManual(flowEngine.context.app.requirejs, collectionTrigger().TriggerFieldsetLoader);
    },
    validate(config) {
      const collection = resolveTarget(flowEngine.context.dataSourceManager, config?.collection);
      if (!collection || typeof config.mode !== 'number' || ![1, 2, 3, 4].includes(config.mode)) return false;
      return collection.options.view || collection.template === 'view'
        ? validTableName(config.sourceTable) && (!config.sourceKey || validTableName(config.sourceKey))
        : !config.sourceTable && !config.sourceKey;
    },
    useVariables(config, options) {
      const record = collectionTrigger()?.useVariables?.(config, options) ?? [];
      return [...record, ...useEventVariables(options)];
    },
    useInitializers: (config) => collectionTrigger()?.useInitializers?.(config),
    getCreateModelMenuItem: (args) => collectionTrigger()?.getCreateModelMenuItem?.(args),
    useTempAssociationSource: (config, current) => collectionTrigger()?.useTempAssociationSource?.(config, current),
  });
}
