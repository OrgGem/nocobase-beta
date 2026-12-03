// SPDX-License-Identifier: Apache-2.0

import { vi, describe, it, expect } from 'vitest';
import { decodeCollectionPath, encodeCollectionPath } from '../EmbedSettingsCollectionSelect';
import { EmbedSettingsBlockModel, pluginRequiresCollection } from '../models/EmbedSettingsBlockModel';

const getSelectPluginStep = () => {
  const modelClass = EmbedSettingsBlockModel as typeof EmbedSettingsBlockModel & {
    globalFlowRegistry: {
      getFlow: (key: string) => {
        steps: {
          selectPlugin: {
            defaultParams: (ctx: {
              app?: unknown;
              model?: { props?: Record<string, unknown> };
            }) => Record<string, unknown>;
            beforeParamsSave: (
              ctx: {
                model: {
                  props?: Record<string, unknown>;
                  stepParams?: Record<string, Record<string, Record<string, unknown>>>;
                  setProps: (props: Record<string, unknown>) => void;
                };
                app?: unknown;
              },
              params: Record<string, unknown>,
            ) => Promise<void>;
            handler: (
              ctx: {
                model: { props?: Record<string, unknown>; setProps: (props: Record<string, unknown>) => void };
                app?: unknown;
              },
              params: Record<string, unknown>,
            ) => Promise<void>;
          };
        };
      };
    };
  };
  return modelClass.globalFlowRegistry.getFlow('embedSettingsBlockSettings').steps.selectPlugin;
};

describe('EmbedSettingsBlockModel - handler logic', () => {
  describe('setProps logic', () => {
    it('sets pluginName and enabledTabKeys without polluting dataSourceName when no collection is set', async () => {
      const setProps = vi.fn();
      await getSelectPluginStep().handler(
        { model: { setProps } },
        {
          pluginName: 'demo',
          enabledTabKeys: ['demo.tab1', 'demo.tab2'],
          collectionPath: undefined,
        },
      );

      expect(setProps).toHaveBeenCalledWith({
        pluginName: 'demo',
        enabledTabKeys: ['demo.tab1', 'demo.tab2'],
        dataSourceName: undefined,
        collectionName: undefined,
      });
    });

    it('handles collectionPath with valid data source and collection', async () => {
      const setProps = vi.fn();
      await getSelectPluginStep().handler(
        { model: { setProps } },
        {
          pluginName: 'demo',
          enabledTabKeys: undefined,
          collectionPath: 'custom-ds::orders',
        },
      );

      expect(setProps).toHaveBeenCalledWith({
        pluginName: 'demo',
        enabledTabKeys: undefined,
        dataSourceName: 'custom-ds',
        collectionName: 'orders',
      });
    });

    it('handles non-array enabledTabKeys as undefined', async () => {
      const setProps = vi.fn();
      await getSelectPluginStep().handler(
        { model: { setProps } },
        {
          pluginName: 'demo',
          enabledTabKeys: 'not-an-array',
          collectionPath: undefined,
        },
      );

      expect(setProps).toHaveBeenCalledWith(expect.objectContaining({ enabledTabKeys: undefined }));
    });
  });

  describe('encode/decode round-trip for model props', () => {
    it('preserves data source and collection through encode/decode', () => {
      const original = { dataSourceName: 'my-ds', collectionName: 'products' };
      const encoded = encodeCollectionPath(original.dataSourceName, original.collectionName);
      const decoded = decodeCollectionPath(encoded);
      expect(decoded).toEqual(original);
    });

    it('returns undefined encoded path when no collection is set', () => {
      const encoded = encodeCollectionPath(undefined, undefined);
      expect(encoded).toBeUndefined();
    });
  });

  describe('restart and props fallback resilience', () => {
    it('preserves existing model props when beforeRender runs with empty stepParams', async () => {
      const step = getSelectPluginStep();
      const setProps = vi.fn();
      const existingProps = {
        pluginName: 'git-manager',
        enabledTabKeys: ['git-manager.repositories'],
        dataSourceName: 'main',
        collectionName: 'orders',
      };

      expect(step.defaultParams({ model: { props: existingProps } })).toEqual({
        pluginName: 'git-manager',
        enabledTabKeys: ['git-manager.repositories'],
        collectionPath: 'main::orders',
      });

      await step.handler({ model: { props: existingProps, setProps } }, {});
      expect(setProps).toHaveBeenCalledWith(existingProps);
    });

    it('preserves collection selection when plugin settings are not registered yet during restart', async () => {
      const setProps = vi.fn();
      const app = {
        pluginSettingsManager: {
          has: () => false,
          get: () => undefined,
          getSetting: () => undefined,
        },
      };

      await getSelectPluginStep().handler(
        { app, model: { props: {}, setProps } },
        {
          pluginName: 'visualization-templates',
          enabledTabKeys: ['visualization-templates.index'],
          collectionPath: 'main::orders',
        },
      );

      expect(setProps).toHaveBeenCalledWith({
        pluginName: 'visualization-templates',
        enabledTabKeys: ['visualization-templates.index'],
        dataSourceName: 'main',
        collectionName: 'orders',
      });
    });

    it('reads requiresCollection via getSetting even when v1 has() is temporarily false before ACL settles', () => {
      const app = {
        pluginSettingsManager: {
          has: () => false,
          get: () => null,
          getSetting: (name: string) =>
            name === 'visualization-templates' ? { embedSettings: { requiresCollection: true } } : undefined,
        },
      };

      expect(pluginRequiresCollection(app, 'plugin-visualization-templates')).toBe(true);
    });

    it('synchronously clears stale collection props and stepParams in beforeParamsSave before saveStepParams serializes', async () => {
      const app = {
        pluginSettingsManager: {
          has: (name: string) => name === 'plain',
          get: (name: string) => (name === 'plain' ? { name: 'plain' } : undefined),
          getSetting: (name: string) => (name === 'plain' ? {} : undefined),
        },
      };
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

      await getSelectPluginStep().beforeParamsSave(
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
    });
  });
});
