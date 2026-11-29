// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { App } from 'antd';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BuildUITemplateManager,
  isSelectableCollection,
  resolveTemplateLibraryRoutePath,
} from '../BuildUITemplateManager';

const mocks = vi.hoisted(() => {
  const spaceApi = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    destroy: vi.fn(),
    build: vi.fn(),
  };
  const collectionApi = {
    list: vi.fn(),
  };
  const aiApi = {
    listLLMServices: vi.fn(),
    listModels: vi.fn(),
  };
  const navigate = vi.fn();
  const getRoutePath = vi.fn((name: string) => `/admin/settings/${name.replaceAll('.', '/')}`);
  const apiClient = {
    resource: vi.fn((name: string) => {
      if (name === 'aiBuildUiTemplateSpaces') return spaceApi;
      if (name === 'collections') return collectionApi;
      return aiApi;
    }),
  };
  const t = (key: string, values?: Record<string, string | number>) =>
    values ? key.replace(/\{\{(\w+)\}\}/g, (_match, k: string) => String(values[k])) : key;

  return { spaceApi, collectionApi, aiApi, navigate, getRoutePath, apiClient, t };
});

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({
    apiClient: mocks.apiClient,
    router: { navigate: mocks.navigate },
    pluginSettingsManager: { getRoutePath: mocks.getRoutePath },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

describe('BuildUITemplateManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads spaces, collections, and LLM services once on mount without an infinite request loop', async () => {
    mocks.spaceApi.list.mockResolvedValue({
      data: {
        data: [
          {
            id: 'space-1',
            title: 'Order Block Space',
            llmService: 'openai',
            model: 'gpt-4o',
            type: 'block',
            targetCollection: 'orders',
            status: 'completed',
            buildPhase: 'completed',
            templateUid: 'tpl-block-1',
            promptRequirements: 'Show order summary',
          },
          {
            id: 'space-2',
            title: 'Order Popup Space',
            llmService: 'openai',
            model: 'gpt-4o',
            type: 'popup',
            targetCollection: 'orders',
            status: 'completed',
            buildPhase: 'completed',
            templateUid: 'tpl-popup-2',
            promptRequirements: 'Popup edit form',
          },
        ],
      },
    });
    mocks.collectionApi.list.mockResolvedValue({ data: { data: [] } });
    mocks.aiApi.listLLMServices.mockResolvedValue({ data: { data: [{ name: 'openai', title: 'OpenAI' }] } });

    render(
      <App>
        <BuildUITemplateManager />
      </App>,
    );

    expect(await screen.findByText('Order Block Space')).toBeTruthy();
    expect(await screen.findByText('Order Popup Space')).toBeTruthy();

    // Allow microtasks and additional renders to settle and verify no runaway loop occurs
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mocks.spaceApi.list).toHaveBeenCalledTimes(1);
    expect(mocks.spaceApi.list).toHaveBeenCalledWith({ sort: ['-createdAt'], paginate: false });
    expect(mocks.collectionApi.list).toHaveBeenCalledTimes(1);
    expect(mocks.collectionApi.list).toHaveBeenCalledWith({ paginate: false });
    expect(mocks.aiApi.listLLMServices).toHaveBeenCalledTimes(1);

    const viewButtons = screen.getAllByRole('button', { name: /View Template Library/i });
    expect(viewButtons).toHaveLength(2);

    await userEvent.click(viewButtons[0]);
    expect(mocks.navigate).toHaveBeenCalledWith('/admin/settings/ui-templates/block');

    await userEvent.click(viewButtons[1]);
    expect(mocks.navigate).toHaveBeenCalledWith('/admin/settings/ui-templates/popup');
  });

  it('filters out Build Guide, FlowModel, hidden, and system collections while keeping business collections beyond 20', () => {
    const rawCollections = [
      { name: 'aiBuildGuideRuns', title: 'Guide Runs' },
      { name: 'aiBuildGuideSpaces', title: 'Guide Spaces' },
      { name: 'aiBuildUiTemplateSpaces', title: 'Template Spaces' },
      { name: 'flowModels', title: 'Flow Models' },
      { name: 'flowModelTemplates', title: 'Templates' },
      { name: 'internalHidden', hidden: true },
      { name: 'systemAudit', dataCategory: 'system' },
      ...Array.from({ length: 22 }, (_, index) => ({
        name: `business_col_${index + 1}`,
        title: `Business ${index + 1}`,
      })),
    ];

    const selectable = rawCollections.filter(isSelectableCollection);
    expect(selectable).toHaveLength(22);
    expect(selectable.some((c) => c.name.startsWith('aiBuildGuide'))).toBe(false);
    expect(selectable.some((c) => c.name === 'aiBuildUiTemplateSpaces')).toBe(false);
    expect(selectable.some((c) => c.name === 'business_col_22')).toBe(true);

    const fallbackPopupRoute = resolveTemplateLibraryRoutePath({}, 'popup');
    expect(fallbackPopupRoute.routePath).toBe('/admin/settings/ui-templates/popup');
  });

  it('polls active builds without re-fetching collections or services', async () => {
    vi.useFakeTimers();
    try {
      mocks.spaceApi.list
        .mockResolvedValueOnce({
          data: {
            data: [
              {
                id: 'space-building',
                title: 'Active Build Space',
                status: 'building',
                buildPhase: 'generating',
              },
            ],
          },
        })
        .mockResolvedValueOnce({
          data: {
            data: [
              {
                id: 'space-building',
                title: 'Active Build Space',
                status: 'completed',
                buildPhase: 'completed',
                templateUid: 'tpl-done',
              },
            ],
          },
        });
      mocks.collectionApi.list.mockResolvedValue({ data: { data: [] } });
      mocks.aiApi.listLLMServices.mockResolvedValue({ data: { data: [] } });

      render(
        <App>
          <BuildUITemplateManager />
        </App>,
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.spaceApi.list).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      expect(mocks.spaceApi.list).toHaveBeenCalledTimes(2);

      // Once completed, polling stops
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6500);
      });
      expect(mocks.spaceApi.list).toHaveBeenCalledTimes(2);
      expect(mocks.collectionApi.list).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
