// SPDX-License-Identifier: Apache-2.0

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeConfig } from '../../types';
import ThemeEditorPanel from '../components/ThemeEditorPanel';
import { ANTD_STYLE_THEME_REFRESH_EVENT, type ThemeItem } from '../themeApi';
import { DRAWER_WIDTH_STORAGE_KEY } from '../utils/drawerWidth';

const mocks = vi.hoisted(() => ({
  dispatchEvent: vi.fn(),
  request: vi.fn(),
  setOption: vi.fn(),
  setCurrentEditingTheme: vi.fn(),
  setCurrentSettingTheme: vi.fn(),
  setGlobalTheme: vi.fn(),
  themeEditorProps: [] as Array<{
    onThemeChange: (theme: { name: string; key: string; config: ThemeConfig }) => void;
    embedded?: boolean;
  }>,
  user: { id: 1, systemSettings: { antdStyleThemeId: 1 } as Record<string, unknown> },
}));

vi.mock('@nocobase/client-v2', () => ({
  defaultTheme: { name: 'Default theme', token: { motionUnit: 0.03, colorSettings: '#F18B62' } },
  useGlobalTheme: () => ({
    theme: { name: 'Current global theme', token: {} },
    setTheme: mocks.setGlobalTheme,
    setCurrentSettingTheme: mocks.setCurrentSettingTheme,
    setCurrentEditingTheme: mocks.setCurrentEditingTheme,
  }),
}));

vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => ({
    i18n: { language: 'en-US' },
    user: mocks.user,
    api: {
      request: mocks.request,
      auth: {
        setOption: mocks.setOption,
      },
    },
    app: {
      eventBus: {
        dispatchEvent: mocks.dispatchEvent,
      },
    },
  }),
}));

vi.mock('@nocobase/utils/client', () => ({
  error: vi.fn(),
}));

vi.mock('../../client/antd-token-previewer', () => ({
  enUS: {},
  zhCN: {},
  ThemeEditor: (props: {
    onThemeChange: (theme: { name: string; key: string; config: ThemeConfig }) => void;
    embedded?: boolean;
  }) => {
    mocks.themeEditorProps.push(props);
    return (
      <button
        type="button"
        data-testid="change-theme"
        onClick={() =>
          props.onThemeChange({
            name: 'Custom Theme',
            key: 'custom',
            config: {
              name: 'Preview theme',
              token: {
                colorPrimary: '#00b96b',
              },
            },
          })
        }
      >
        Change theme
      </button>
    );
  },
}));

vi.mock('../../client/locale', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en-US' },
  }),
}));

describe('ThemeEditorPanel UX, drawer sizing, and non-reloading save', () => {
  const settingTheme: ThemeConfig = {
    name: 'Theme before editing',
    token: {
      colorPrimary: '#1677ff',
    },
  };

  const editingTheme: ThemeItem = {
    id: 1,
    config: {
      name: 'Theme before editing',
      token: {
        colorPrimary: '#1677ff',
      },
    },
    optional: true,
  };

  const Header = ({ title, extra }: { title?: React.ReactNode; extra?: React.ReactNode }) => (
    <div>
      <span>{title}</span>
      <div>{extra}</div>
    </div>
  );

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(DRAWER_WIDTH_STORAGE_KEY);
    mocks.themeEditorProps.length = 0;
    mocks.user.systemSettings = { antdStyleThemeId: 1 };
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1600 });

    mocks.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'antdStyleThemeConfig:list') {
        return { data: { data: [editingTheme] } };
      }
      if (url === 'antdStyleThemeConfig:update/1') {
        return {};
      }
      if (url === 'antdStyleThemeConfig:create') {
        return { data: { data: { id: 99 } } };
      }
      if (url === 'users:updateAntdStyleTheme') {
        return {};
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  });

  it('applies wide default drawer width (780px) and updates embedTarget on preset & keyboard resize', () => {
    const embedTarget = document.createElement('div');

    render(
      <App>
        <ThemeEditorPanel
          view={{ Header, close: vi.fn() }}
          embedTarget={embedTarget}
          editingTheme={editingTheme}
          initialTheme={editingTheme.config || {}}
          settingTheme={settingTheme}
        />
      </App>,
    );

    expect(mocks.themeEditorProps.at(-1)?.embedded).toBe(true);
    expect(embedTarget.style.width).toBe('780px');

    fireEvent.click(screen.getByText('Extra wide width'));
    expect(embedTarget.style.width).toBe('1040px');
    expect(window.localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY)).toBe('1040');

    const separator = screen.getByRole('separator', { name: 'Resize theme editor panel' });
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(embedTarget.style.width).toBe('1000px');
  });

  it('creates a new theme and applies it in memory without reloading the page', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const onSaved = vi.fn();
    const refreshSpy = vi.fn();
    window.addEventListener(ANTD_STYLE_THEME_REFRESH_EVENT, refreshSpy);

    render(
      <App>
        <ThemeEditorPanel
          view={{ Header, close }}
          onSaved={onSaved}
          editingTheme={null}
          initialTheme={{ name: '', token: { colorPrimary: '#4F46E5' } }}
          settingTheme={settingTheme}
        />
      </App>,
    );

    const nameInput = screen.getByLabelText('Please set a name for this theme');
    fireEvent.change(nameInput, { target: { value: 'Enterprise Emerald' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => {
      expect(close).toHaveBeenCalledWith(undefined, true);
    });

    expect(mocks.user.systemSettings.antdStyleThemeId).toBe(99);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 99,
        optional: true,
        config: expect.objectContaining({ name: 'Enterprise Emerald' }),
      }),
      true,
    );
    expect(refreshSpy).toHaveBeenCalled();
    window.removeEventListener(ANTD_STYLE_THEME_REFRESH_EVENT, refreshSpy);
  });
});
