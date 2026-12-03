// SPDX-License-Identifier: Apache-2.0

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import getDesignToken from '../../client/antd-token-previewer/utils/getDesignToken';
import ThemeListPage from '../pages/ThemeListPage';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  const embed = vi.fn();
  const eventBus = new EventTarget();
  return {
    embed,
    request,
    api: { request },
    viewer: { embed },
    app: { eventBus },
    user: { id: 1, systemSettings: { antdStyleThemeId: 1 } as Record<string, unknown> },
  };
});

vi.mock('@nocobase/client-v2', () => ({
  defaultTheme: { name: 'Default', token: { colorSettings: '#F18B62', motionUnit: 0.03 } },
  useGlobalTheme: () => ({
    theme: { name: 'Default', token: { colorPrimary: '#1677ff' } },
    getCurrentEditingTheme: () => null,
    getCurrentSettingTheme: () => null,
  }),
}));

vi.mock('@nocobase/flow-engine', () => ({
  GLOBAL_EMBED_CONTAINER_ID: 'nocobase-embed-container',
  EMBED_REPLACING_DATA_KEY: 'nocobaseEmbedReplacing',
  useFlowContext: () => ({
    user: mocks.user,
    api: mocks.api,
    viewer: mocks.viewer,
    app: mocks.app,
  }),
}));

vi.mock('@nocobase/utils/client', () => ({
  error: vi.fn(),
}));

vi.mock('../../client/antd-token-previewer', () => ({
  Primary: () => <div data-testid="primary-overview">Preview</div>,
  ThemeEditor: () => <div data-testid="theme-editor" />,
  enUS: {},
  zhCN: {},
}));

vi.mock('../../client/locale', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en-US' },
  }),
}));

describe('ThemeListPage & getDesignToken performance optimizations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.systemSettings = { antdStyleThemeId: 1 };
    document.body.innerHTML = '<div id="nocobase-embed-container"></div>';

    mocks.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'antdStyleThemeConfig:list') {
        return {
          data: {
            data: [
              { id: 1, default: true, optional: true, config: { name: 'Default', token: { colorPrimary: '#1677ff' } } },
              {
                id: 2,
                default: false,
                optional: true,
                config: { name: 'VPBank Light', token: { colorPrimary: '#00B74F' } },
              },
            ],
          },
        };
      }
      if (url === 'users:updateAntdStyleTheme') {
        return {};
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
  });

  it('memoizes getDesignToken by config reference to avoid repeated synchronous derivations', () => {
    const configA = { token: { colorPrimary: '#00B74F' } };
    const first = getDesignToken(configA);
    const second = getDesignToken(configA);
    expect(second).toBe(first);

    const configB = { token: { colorPrimary: '#4F46E5' } };
    const third = getDesignToken(configB);
    expect(third).not.toBe(first);
    expect(third.colorPrimary).toBe('#4f46e5');
  });

  it('opens ThemeEditorPanel inside #nocobase-embed-container with wide sizing and applies themes in 1 click', async () => {
    render(
      <App>
        <ThemeListPage />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getByText('VPBank Light')).toBeTruthy();
    });

    const editButtons = screen.getAllByLabelText('Edit');
    fireEvent.click(editButtons[1]);

    expect(mocks.embed).toHaveBeenCalledTimes(1);
    const embedConfig = mocks.embed.mock.calls[0][0];
    expect(embedConfig.target.id).toBe('nocobase-embed-container');
    embedConfig.onOpen();
    expect(embedConfig.target.style.width).toBe('780px');

    const applyButtons = screen.getAllByLabelText('Apply');
    await act(async () => {
      fireEvent.click(applyButtons[0]);
    });

    expect(mocks.request).toHaveBeenCalledWith({
      url: 'users:updateAntdStyleTheme',
      method: 'post',
      data: { themeId: 2 },
    });
    expect(mocks.user.systemSettings.antdStyleThemeId).toBe(2);
  });
});
