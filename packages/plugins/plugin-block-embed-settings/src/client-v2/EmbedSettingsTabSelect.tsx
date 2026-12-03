// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useRef } from 'react';
import { observer, useForm } from '@formily/react';
import { Checkbox, Empty, Space, Typography } from 'antd';
import { useApp } from '@nocobase/client-v2';
import { useT } from './locale';
import { collectEmbeddablePluginTabs } from './EmbedSettingsPluginSelect';
import { resolvePluginSettingsName, resolveSelectedPluginTabs } from '../shared/pluginSettingsHelpers';
import type { EmbedSettingsTabSelectProps } from './types';

const { Text } = Typography;

export const EmbedSettingsTabSelect = observer((props: EmbedSettingsTabSelectProps) => {
  const { value, onChange, disabled, ...others } = props;
  const form = useForm();
  const app = useApp();
  const t = useT();
  const pluginName = form.values?.pluginName as string | undefined;
  const resolvedPluginName = resolvePluginSettingsName(app.pluginSettingsManager, pluginName);
  const previousPluginNameRef = useRef<string | undefined>(resolvedPluginName);

  const options = useMemo(() => {
    return collectEmbeddablePluginTabs(app, resolvedPluginName).map((tab) => ({
      value: tab.value,
      label: tab.label,
    }));
  }, [app, resolvedPluginName]);

  useEffect(() => {
    if (!resolvedPluginName) {
      if (Array.isArray(value) && value.length > 0) {
        onChange?.([]);
      }
      previousPluginNameRef.current = resolvedPluginName;
      return;
    }

    if (options.length === 0) {
      return;
    }

    // Plugin changed: preserve existing selection if keys still exist, otherwise select all
    if (previousPluginNameRef.current !== resolvedPluginName) {
      const prevPlugin = previousPluginNameRef.current;
      previousPluginNameRef.current = resolvedPluginName;
      if (Array.isArray(value) && value.length > 0) {
        const preserved = resolveSelectedPluginTabs(
          options,
          value,
          prevPlugin || pluginName,
          resolvedPluginName,
          app.pluginSettingsManager,
        ).map((tab) => tab.value);
        if (preserved.length > 0) {
          onChange?.(preserved);
          return;
        }
      }
      onChange?.(options.map((option) => option.value));
      return;
    }

    // Same plugin: select all only for an uninitialized selection.
    if (!Array.isArray(value)) {
      onChange?.(options.map((option) => option.value));
      return;
    }
  }, [app.pluginSettingsManager, onChange, options, pluginName, resolvedPluginName, value]);

  const checkedValues = useMemo(() => {
    if (!Array.isArray(value)) return [];
    return resolveSelectedPluginTabs(options, value, pluginName, resolvedPluginName, app.pluginSettingsManager).map(
      (tab) => tab.value,
    );
  }, [app.pluginSettingsManager, options, pluginName, resolvedPluginName, value]);

  if (!resolvedPluginName) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('Please select a plugin first')} />;
  }

  if (options.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No embeddable tabs found')} />;
  }

  return (
    <>
      <Checkbox.Group {...others} value={checkedValues} disabled={disabled} onChange={onChange}>
        <Space direction="vertical">
          {options.map((option) => (
            <Checkbox key={option.value} value={option.value}>
              {option.label}
            </Checkbox>
          ))}
        </Space>
      </Checkbox.Group>
      <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
        {t('Only enabled tabs will be shown in the block')}
      </Text>
    </>
  );
});
