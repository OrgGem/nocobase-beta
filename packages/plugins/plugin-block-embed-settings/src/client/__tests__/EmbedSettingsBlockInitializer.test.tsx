// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mockPluginOptions = vi.fn<[], { loading: boolean; options: Array<{ label: string; value: string }> }>(() => ({
  loading: false,
  options: [{ label: 'API Manager', value: 'api-manager' }],
}));

vi.mock('../EmbedSettingsPluginSelect', () => ({
  EmbedSettingsPluginSelect: () => null,
  useEnabledEmbedSettingsPluginOptions: () => mockPluginOptions(),
}));

vi.mock('@nocobase/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nocobase/client')>();
  return {
    ...actual,
    useSchemaInitializerItem: () => ({
      name: 'embedSettings',
      title: 'Plugin Settings',
      icon: 'SettingOutlined',
    }),
    SchemaInitializerSubMenu: (props: { name?: string; title?: string; items?: Array<{ name?: string }> }) => (
      <div data-testid="submenu" data-name={props.name} data-title={props.title}>
        {(props.items || []).map((it) => (
          <span key={it.name} data-testid={`submenu-item-${it.name}`} />
        ))}
      </div>
    ),
  };
});

describe('PluginBlockEmbedSettingsClient v1 block initializer registration', () => {
  it('registers Component-based submenu item compatible with SchemaInitializerItemGroup search', async () => {
    const { PluginBlockEmbedSettingsClient } = await import('../index');
    const addComponents = vi.fn();
    const addItem = vi.fn();

    await PluginBlockEmbedSettingsClient.prototype.load.call(({
      options: { name: 'plugin-block-embed-settings' },
      t: (k: string) => k,
      flowEngine: {
        registerModels: vi.fn(),
      },
      app: {
        addComponents,
        use: vi.fn(),
        schemaSettingsManager: { add: vi.fn() },
        pluginSettingsManager: { add: vi.fn() },
        schemaInitializerManager: { addItem },
      },
    } as unknown) as InstanceType<typeof PluginBlockEmbedSettingsClient>);

    expect(addComponents).toHaveBeenCalledOnce();
    expect(addComponents.mock.calls[0][0]).toHaveProperty('EmbedSettingsBlockSubMenu');

    expect(addItem).toHaveBeenCalledWith(
      'page:addBlock',
      'otherBlocks.embedSettings',
      expect.objectContaining({
        name: 'embedSettings',
        Component: 'EmbedSettingsBlockSubMenu',
      }),
    );

    const registeredItem = addItem.mock.calls[0][2] as Record<string, unknown>;
    expect(registeredItem.type).toBeUndefined();
  });

  it('renders EmbedSettingsBlockSubMenu with enabled plugin items', async () => {
    const { EmbedSettingsBlockSubMenu } = await import('../EmbedSettingsBlockInitializer');
    render(<EmbedSettingsBlockSubMenu />);

    expect(screen.getByTestId('submenu').getAttribute('data-name')).toBe('embedSettings');
    expect(screen.getByTestId('submenu-item-api-manager')).toBeTruthy();
  });
});
