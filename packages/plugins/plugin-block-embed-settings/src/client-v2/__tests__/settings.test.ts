// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import * as ClientV2 from '@nocobase/client-v2';
import { ACLContext, createMockClient } from '@nocobase/client-v2';
import { describe, expect, it, vi } from 'vitest';
import { EmbedSettingsBlock } from '../EmbedSettingsBlock';
import { collectEmbeddablePluginTabs } from '../EmbedSettingsPluginSelect';
import { EmbedSettingsBlockModel } from '../models/EmbedSettingsBlockModel';
import Plugin from '../plugin';

describe('Embed settings with native V2 registry', () => {
  it('excludes hidden/dynamic and denied tabs using the native settings snapshot', () => {
    const app = createMockClient();
    const manager = app.pluginSettingsManager;
    manager.addMenuItem({ key: 'demo', title: 'Demo' });
    manager.addPageTabItem({
      menuKey: 'demo',
      key: 'index',
      title: 'Index',
      componentLoader: async () => ({ default: () => null }),
    });
    manager.addPageTabItem({
      menuKey: 'demo',
      key: ':name',
      title: false,
      hidden: true,
      componentLoader: async () => ({ default: () => null }),
    });
    manager.setAclSnippets(['!pm.demo.:name']);
    expect(collectEmbeddablePluginTabs(app, 'demo').map((tab) => tab.value)).toEqual(['demo.index']);
    manager.setAclSnippets(['!pm.demo.index']);
    expect(collectEmbeddablePluginTabs(app, 'demo')).toEqual([]);
  });

  it('retains an ACL-granted child tab without requiring a parent-menu grant', () => {
    const app = createMockClient();
    const manager = app.pluginSettingsManager;
    manager.addMenuItem({ key: 'demo', title: 'Demo' });
    manager.addPageTabItem({
      menuKey: 'demo',
      key: 'index',
      title: 'Index',
      componentLoader: async () => ({ default: () => null }),
    });
    manager.addPageTabItem({
      menuKey: 'demo',
      key: 'restricted',
      title: 'Restricted',
      componentLoader: async () => ({ default: () => null }),
    });
    manager.setAclSnippets(['!pm.demo', 'pm.demo.index', '!pm.demo.restricted']);

    expect(collectEmbeddablePluginTabs(app, 'demo').map((tab) => tab.value)).toEqual(['demo.index']);
  });

  it('uses the server plugin name for settings ACL entries and links Plugin Manager settings', async () => {
    const app = createMockClient();
    await new Plugin({}, app).load();
    const menu = app.pluginSettingsManager.get('block-embed-settings');
    expect(menu.aclSnippet).toBe('pm.plugin-block-embed-settings');
    expect(menu.children[0].aclSnippet).toBe('pm.plugin-block-embed-settings');
    expect(app.pluginSettingsManager.hasPluginSettings('plugin-block-embed-settings')).toBe(true);
  });

  it('translates flow labels with plugin namespace and gates collectionPath by requiresCollection', async () => {
    const app = createMockClient();
    app.pluginSettingsManager.addMenuItem({ key: 'plain', title: 'Plain' });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'plain',
      key: 'index',
      title: 'Plain',
      Component: () => null,
    });
    app.pluginSettingsManager.addMenuItem({
      key: 'needs-collection',
      title: 'Needs Collection',
      embedSettings: { requiresCollection: true },
    });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'needs-collection',
      key: 'index',
      title: 'Needs Collection',
      Component: () => null,
    });

    const modelClass = EmbedSettingsBlockModel as typeof EmbedSettingsBlockModel & {
      globalFlowRegistry: {
        getFlow: (key: string) => {
          steps: {
            selectPlugin: {
              uiSchema: (ctx: unknown) => {
                pluginName: { title: string };
                enabledTabKeys: { title: string };
                collectionPath: {
                  title: string;
                  'x-reactions': (field: {
                    form: { values?: { pluginName?: string } };
                    hidden?: boolean;
                    required?: boolean;
                    value?: unknown;
                    setValue: (val: unknown) => void;
                  }) => void;
                };
              };
              handler: (ctx: unknown, params: Record<string, unknown>) => Promise<void>;
            };
          };
        };
      };
    };
    const step = modelClass.globalFlowRegistry.getFlow('embedSettingsBlockSettings').steps.selectPlugin;
    const tSpy = vi.fn((key: string) => key);
    const setProps = vi.fn();
    const ctx = { app, t: tSpy, model: { props: {}, setProps } };

    const schema = step.uiSchema(ctx);
    expect(tSpy).toHaveBeenCalledWith('Select plugin', {
      ns: ['plugin-block-embed-settings', 'client'],
      nsMode: 'fallback',
    });
    expect(tSpy).toHaveBeenCalledWith('Enabled tabs', {
      ns: ['plugin-block-embed-settings', 'client'],
      nsMode: 'fallback',
    });

    const setValue = vi.fn();
    const plainField = { form: { values: { pluginName: 'plain' } }, value: 'main::orders', setValue };
    schema.collectionPath['x-reactions'](plainField);
    expect(plainField).toMatchObject({ hidden: true, required: false });
    expect(setValue).toHaveBeenCalledWith(undefined);

    const collectionField = { form: { values: { pluginName: 'needs-collection' } }, setValue: vi.fn() };
    schema.collectionPath['x-reactions'](collectionField);
    expect(collectionField).toMatchObject({ hidden: false, required: true });

    await step.handler(ctx, { pluginName: 'plain', enabledTabKeys: ['plain.index'] });
    expect(setProps).toHaveBeenLastCalledWith({
      pluginName: 'plain',
      enabledTabKeys: ['plain.index'],
      dataSourceName: undefined,
      collectionName: undefined,
    });

    await step.handler(ctx, {
      pluginName: 'needs-collection',
      enabledTabKeys: ['needs-collection.index'],
      collectionPath: 'custom-ds::orders',
    });
    expect(setProps).toHaveBeenLastCalledWith({
      pluginName: 'needs-collection',
      enabledTabKeys: ['needs-collection.index'],
      dataSourceName: 'custom-ds',
      collectionName: 'orders',
    });

    const unloadedSetValue = vi.fn();
    const unloadedField = {
      form: { values: { pluginName: 'not-loaded-yet' } },
      value: 'custom-ds::orders',
      setValue: unloadedSetValue,
    };
    schema.collectionPath['x-reactions'](unloadedField);
    expect(unloadedSetValue).not.toHaveBeenCalled();
  });

  it('resolves v1 plugin/tab aliases and recovers after transient restart errors', async () => {
    vi.useFakeTimers();
    try {
      const app = createMockClient();
      app.pluginSettingsManager.addMenuItem({ key: 'carbone-template-manager', title: 'Carbone' });
      app.pluginSettingsManager.addPageTabItem({
        menuKey: 'carbone-template-manager',
        key: 'connection',
        title: 'Connection',
        Component: () => React.createElement('div', null, 'Connection Tab'),
      });
      app.pluginSettingsManager.addPageTabItem({
        menuKey: 'carbone-template-manager',
        key: 'settings',
        title: 'Settings',
        Component: () => React.createElement('div', null, 'Carbone Settings Tab'),
      });
      app.pluginSettingsManager.addMenuItem({ key: 'cluster-manager', title: 'Cluster' });
      app.pluginSettingsManager.addPageTabItem({
        menuKey: 'cluster-manager',
        key: 'index',
        title: 'Cluster',
        Component: () => React.createElement('div', null, 'Cluster Overview'),
      });

      let serverDown = true;
      vi.spyOn(app.apiClient, 'request').mockImplementation(async (config: unknown) => {
        const url = typeof config === 'string' ? config : (config as { url?: string })?.url;
        if (url === 'embedSettings:enabled') {
          if (serverDown) {
            const err = Object.assign(new Error('Bad Gateway'), { response: { status: 502 } });
            throw err;
          }
          return {
            data: {
              data: [
                { id: 1, pluginName: 'plugin-carbone-template-manager', title: 'Carbone', enabled: true },
                { id: 2, pluginName: 'plugin-cluster-manager', title: 'Cluster', enabled: true },
              ],
            },
          } as never;
        }
        return { data: {} } as never;
      });

      const useAppSpy = vi.spyOn(ClientV2, 'useApp').mockReturnValue(app);
      const aclValue = {
        loading: false,
        data: { data: { role: 'admin', snippets: ['pm.*'], allowAll: true }, meta: {} },
        refresh: async () => undefined,
      };

      render(
        React.createElement(
          ACLContext.Provider,
          { value: aclValue as never },
          React.createElement(EmbedSettingsBlock, {
            pluginName: 'plugin-carbone-template-manager',
            enabledTabKeys: ['plugin-carbone-template-manager.settings'],
          }),
          React.createElement(EmbedSettingsBlock, {
            pluginName: 'plugin-cluster-manager',
            enabledTabKeys: ['plugin-cluster-manager'],
          }),
        ),
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByText('Carbone Settings Tab')).toBeNull();

      serverDown = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });

      vi.useRealTimers();
      await waitFor(() => {
        expect(screen.getByText('Carbone Settings Tab')).toBeTruthy();
        expect(screen.getByText('Cluster Overview')).toBeTruthy();
      });
      expect(screen.queryByText('Connection Tab')).toBeNull();
      useAppSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs model.props in beforeParamsSave and ignores stale collection props in renderComponent when stepParams switches to a normal plugin', async () => {
    const app = createMockClient();
    app.pluginSettingsManager.addMenuItem({ key: 'plain', title: 'Plain' });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'plain',
      key: 'index',
      title: 'Plain',
      Component: () => null,
    });

    const modelClass = EmbedSettingsBlockModel as typeof EmbedSettingsBlockModel & {
      globalFlowRegistry: {
        getFlow: (key: string) => {
          steps: {
            selectPlugin: {
              beforeParamsSave: (ctx: unknown, params: Record<string, unknown>) => Promise<void>;
            };
          };
        };
      };
    };
    const step = modelClass.globalFlowRegistry.getFlow('embedSettingsBlockSettings').steps.selectPlugin;
    const setProps = vi.fn();
    const stepParams = {
      embedSettingsBlockSettings: {
        selectPlugin: {
          pluginName: 'plain',
          enabledTabKeys: ['plain.index'],
          collectionPath: 'main::users',
        },
      },
    };
    const params: Record<string, unknown> = {
      pluginName: 'plain',
      enabledTabKeys: ['plain.index'],
      collectionPath: 'main::users',
    };

    await step.beforeParamsSave(
      {
        app,
        model: {
          props: {
            pluginName: 'visualization-templates',
            enabledTabKeys: ['visualization-templates.executive'],
            dataSourceName: 'main',
            collectionName: 'users',
          },
          stepParams,
          setProps,
        },
      },
      params,
    );

    expect(params.collectionPath).toBeUndefined();
    expect(stepParams.embedSettingsBlockSettings.selectPlugin).not.toHaveProperty('collectionPath');
    expect(setProps).toHaveBeenCalledWith({
      pluginName: 'plain',
      enabledTabKeys: ['plain.index'],
      dataSourceName: undefined,
      collectionName: undefined,
    });

    const fakeInstance = Object.defineProperties(Object.create(EmbedSettingsBlockModel.prototype), {
      context: { value: { app } },
      props: {
        value: {
          pluginName: 'visualization-templates',
          enabledTabKeys: ['visualization-templates.executive'],
          dataSourceName: 'main',
          collectionName: 'users',
        },
      },
      getStepParams: {
        value: () => ({
          pluginName: 'plain',
          enabledTabKeys: ['plain.index'],
        }),
      },
    }) as EmbedSettingsBlockModel;
    const element = fakeInstance.renderComponent();
    expect(element.props).toEqual({
      pluginName: 'plain',
      enabledTabKeys: ['plain.index'],
      dataSourceName: undefined,
      collectionName: undefined,
    });
  });
});
