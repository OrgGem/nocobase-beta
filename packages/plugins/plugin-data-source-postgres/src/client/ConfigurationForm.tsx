/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { FormTab } from '@formily/antd-v5';
import { onFieldInputValueChange } from '@formily/core';
import { useForm } from '@formily/react';
import { SchemaComponent, useAPIClient } from '@nocobase/client';
import { Select } from 'antd';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_PORT,
  DEFAULT_SCHEMA,
  LIST_SAVED_CONNECTIONS_ACTION,
  NAMESPACE,
  type SavedPostgresConnection,
} from '../constants';

const nsT = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "${NAMESPACE}" })}}`;

function formatSavedConnectionLabel(item: SavedPostgresConnection): string {
  const target = item.database ? `/${item.database}` : '';
  return `${item.displayName} (${item.username}@${item.host}:${item.port}${target})`;
}

interface ConfigurationFormProps {
  from?: 'create' | 'edit';
}

interface SavedConnectionSelectProps {
  value?: string;
  onChange?: (value?: string) => void;
  options?: Array<{ label: string; value: string }>;
  placeholder?: string;
  notFoundContent?: string;
  ariaLabel?: string;
}

const SavedConnectionsContext = createContext<Array<{ label: string; value: string }>>([]);

const SavedConnectionSelect: React.FC<SavedConnectionSelectProps> = ({
  value,
  onChange,
  options,
  placeholder,
  notFoundContent,
  ariaLabel,
}) => {
  const contextOptions = useContext(SavedConnectionsContext);
  const resolvedOptions = contextOptions.length > 0 ? contextOptions : options;
  return (
    <Select
      allowClear
      showSearch
      optionFilterProp="label"
      value={value || undefined}
      onChange={(nextValue) => onChange?.(nextValue || undefined)}
      options={resolvedOptions}
      placeholder={placeholder}
      notFoundContent={notFoundContent}
      aria-label={ariaLabel}
    />
  );
};

export const ConfigurationForm: React.FC<ConfigurationFormProps> = ({ from }) => {
  const form = useForm();
  const api = useAPIClient();
  const apiRef = useRef(api);
  apiRef.current = api;
  const { t } = useTranslation(NAMESPACE);
  const [savedConnections, setSavedConnections] = useState<SavedPostgresConnection[]>([]);
  const savedConnectionsRef = useRef<SavedPostgresConnection[]>([]);

  useEffect(() => {
    savedConnectionsRef.current = savedConnections;
  }, [savedConnections]);

  useEffect(() => {
    const options = (form?.values?.options || {}) as Record<string, unknown>;
    const loadAll =
      typeof options.addAllCollections === 'boolean' ? options.addAllCollections : options.autoDiscover !== false;
    if (options.addAllCollections !== loadAll) {
      form.setValuesIn('options.addAllCollections', loadAll);
    }
    if (options.autoDiscover !== loadAll) {
      form.setValuesIn('options.autoDiscover', loadAll);
    }
    if (from !== 'create') {
      if (Array.isArray(options.selectedCollections) && !Array.isArray(form.values.collections)) {
        form.setValuesIn(
          'collections',
          options.selectedCollections
            .filter((name): name is string => typeof name === 'string' && name.length > 0)
            .map((name) => ({ name, selected: true })),
        );
      }
      if (from === 'edit' || !loadAll) {
        form.setValuesIn('__postgresPreserveSelection', true);
      }
    }
  }, [form, from]);

  useEffect(() => {
    let cancelled = false;
    const loadSavedConnections = async () => {
      try {
        const response = await apiRef.current.request<{ data?: SavedPostgresConnection[] }>({
          url: LIST_SAVED_CONNECTIONS_ACTION,
          method: 'get',
        });
        if (cancelled) return;
        const items = Array.isArray(response?.data?.data) ? response.data.data : [];
        const currentKey = typeof form?.values?.key === 'string' ? form.values.key : '';
        setSavedConnections(from === 'edit' && currentKey ? items.filter((item) => item.key !== currentKey) : items);
      } catch {
        if (!cancelled) setSavedConnections([]);
      }
    };
    loadSavedConnections();
    return () => {
      cancelled = true;
    };
  }, [form, from]);

  useEffect(() => {
    const effectId = 'postgres-saved-connection-sync';
    const updateSecretPlaceholders = (selected?: SavedPostgresConnection) => {
      form.setFieldState('options.password', (state) => {
        state.componentProps = {
          ...state.componentProps,
          placeholder: selected?.hasPassword ? t('Leave blank to reuse saved password') : undefined,
        };
      });
      form.setFieldState('options.sslCa', (state) => {
        state.componentProps = {
          ...state.componentProps,
          placeholder: selected?.hasSslCa ? t('Leave blank to reuse saved CA certificate') : undefined,
        };
      });
    };

    form.addEffects(effectId, () => {
      onFieldInputValueChange('options.sourceConnectionKey', (field) => {
        const key = typeof field.value === 'string' ? field.value : '';
        const selected = savedConnectionsRef.current.find((item) => item.key === key);
        updateSecretPlaceholders(selected);
        if (!selected) return;
        form.setValuesIn('options.host', selected.host);
        form.setValuesIn('options.port', selected.port);
        form.setValuesIn('options.database', selected.database);
        form.setValuesIn('options.schema', selected.schema);
        form.setValuesIn('options.username', selected.username);
        form.setValuesIn('options.ssl', selected.ssl);
        form.setValuesIn('options.password', '');
        form.setValuesIn('options.sslCa', '');
      });

      const clearSavedConnectionIfEndpointChanged = () => {
        const currentKey = form.getValuesIn('options.sourceConnectionKey');
        if (typeof currentKey !== 'string' || !currentKey) return;
        const selected = savedConnectionsRef.current.find((item) => item.key === currentKey);
        if (!selected) return;
        const currentHost = String(form.getValuesIn('options.host') || '').trim();
        const currentPort = Number(form.getValuesIn('options.port') ?? DEFAULT_PORT);
        const currentUsername = String(form.getValuesIn('options.username') || '').trim();
        if (currentHost !== selected.host || currentPort !== selected.port || currentUsername !== selected.username) {
          form.setValuesIn('options.sourceConnectionKey', undefined);
          updateSecretPlaceholders(undefined);
        }
      };

      onFieldInputValueChange('options.host', clearSavedConnectionIfEndpointChanged);
      onFieldInputValueChange('options.port', clearSavedConnectionIfEndpointChanged);
      onFieldInputValueChange('options.username', clearSavedConnectionIfEndpointChanged);
    });

    return () => {
      form.removeEffects(effectId);
    };
  }, [form, t]);

  const savedConnectionOptions = useMemo(
    () =>
      savedConnections.map((item) => ({
        value: item.key,
        label: formatSavedConnectionLabel(item),
      })),
    [savedConnections],
  );

  useEffect(() => {
    form.setFieldState('options.sourceConnectionKey', (state) => {
      state.componentProps = {
        ...state.componentProps,
        options: savedConnectionOptions,
      };
    });
  }, [form, savedConnectionOptions]);

  const schema = useMemo(
    () => ({
      type: 'object',
      properties: {
        displayName: {
          type: 'string',
          title: nsT('Display Name'),
          'x-decorator': 'FormItem',
          'x-component': 'Input',
          'x-decorator-props': {
            tooltip: nsT('The connection name to display in NocoBase'),
          },
          required: true,
        },
        options: {
          type: 'object',
          properties: {
            tabs: {
              type: 'void',
              'x-component': 'FormTab',
              'x-component-props': {},
              properties: {
                connection: {
                  type: 'void',
                  'x-component': 'FormTab.TabPane',
                  'x-component-props': {
                    tab: t('Connection Settings'),
                  },
                  properties: {
                    sourceConnectionKey: {
                      type: 'string',
                      title: nsT('Saved connection'),
                      'x-decorator': 'FormItem',
                      'x-component': 'SavedConnectionSelect',
                      'x-decorator-props': {
                        tooltip: nsT('Reuse an existing PostgreSQL connection or leave blank to create a new one'),
                      },
                      'x-component-props': {
                        options: savedConnectionOptions,
                        placeholder: t('Create new connection'),
                        notFoundContent: t('No saved PostgreSQL connections'),
                        ariaLabel: t('Saved connection'),
                      },
                    },
                    host: {
                      type: 'string',
                      title: nsT('Host'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Input',
                      'x-decorator-props': {
                        tooltip: nsT('PostgreSQL server hostname or IP address'),
                      },
                      default: 'localhost',
                      required: true,
                    },
                    port: {
                      type: 'number',
                      title: nsT('Port'),
                      'x-decorator': 'FormItem',
                      'x-component': 'InputNumber',
                      'x-decorator-props': {
                        tooltip: nsT('PostgreSQL server port number'),
                      },
                      'x-component-props': {
                        min: 1,
                        max: 65535,
                        style: { width: '100%' },
                      },
                      default: DEFAULT_PORT,
                      required: true,
                    },
                    database: {
                      type: 'string',
                      title: nsT('Database'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Input',
                      'x-decorator-props': {
                        tooltip: nsT('Name of the PostgreSQL database'),
                      },
                      required: true,
                    },
                    username: {
                      type: 'string',
                      title: nsT('Username'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Input',
                      'x-decorator-props': {
                        tooltip: nsT('Database username for authentication'),
                      },
                      required: true,
                    },
                    password: {
                      type: 'string',
                      title: nsT('Password'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Password',
                      'x-decorator-props': {
                        tooltip: nsT('Database password for authentication'),
                      },
                    },
                  },
                },
                advanced: {
                  type: 'void',
                  'x-component': 'FormTab.TabPane',
                  'x-component-props': {
                    tab: t('Advanced Settings'),
                  },
                  properties: {
                    schema: {
                      type: 'string',
                      title: nsT('Schema'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Input',
                      'x-decorator-props': {
                        tooltip: nsT('PostgreSQL schema name, defaults to public'),
                      },
                      default: DEFAULT_SCHEMA,
                    },
                    ssl: {
                      type: 'boolean',
                      title: nsT('Use SSL'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Checkbox',
                      'x-decorator-props': {
                        tooltip: nsT('Enable SSL/TLS connection'),
                      },
                      default: false,
                    },
                    sslCa: {
                      type: 'string',
                      title: nsT('CA certificate (PEM)'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Input.TextArea',
                      'x-component-props': { rows: 4 },
                    },
                    addAllCollections: {
                      type: 'boolean',
                      title: nsT('Auto Discover Tables'),
                      'x-decorator': 'FormItem',
                      'x-component': 'Checkbox',
                      'x-decorator-props': {
                        tooltip: nsT('Automatically discover tables from the database'),
                      },
                      'x-reactions': {
                        target: 'options.autoDiscover',
                        fulfill: {
                          state: {
                            value: '{{$self.value}}',
                          },
                        },
                      },
                      default: true,
                    },
                    autoDiscover: {
                      type: 'boolean',
                      'x-hidden': true,
                      default: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
    [savedConnectionOptions, t],
  );

  return (
    <SavedConnectionsContext.Provider value={savedConnectionOptions}>
      <SchemaComponent schema={schema} components={{ FormTab, SavedConnectionSelect }} />
    </SavedConnectionsContext.Provider>
  );
};
