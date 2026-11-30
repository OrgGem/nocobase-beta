// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { App } from 'antd';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BuildUITemplateManager,
  isSelectableCollection,
  resolveCollectionTitle,
  resolveTemplateLibraryRoutePath,
} from '../BuildUITemplateManager';
import { BuildUITemplateManager as LegacyReExportedManager } from '../../client/BuildUITemplateManager';
import { BuildUiTemplateInstructionV2, BuildUiTemplateNodeFieldset, PluginBuildUiTemplateClient } from '../plugin';
import { BUILD_UI_TEMPLATE_INSTRUCTION_KEY } from '../../shared/constants';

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
  const flowContextT = vi.fn((value: string) => {
    if (value === '{{t("Users")}}') {
      return 'Người dùng';
    }
    return value;
  });
  const apiClient = {
    resource: vi.fn((name: string) => {
      if (name === 'aiBuildUiTemplateSpaces') return spaceApi;
      if (name === 'collections') return collectionApi;
      return aiApi;
    }),
  };
  const t = (key: string, values?: Record<string, unknown>) =>
    values
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, k: string) => (values[k] !== undefined ? String(values[k]) : `{{${k}}}`))
      : key;

  class MockPluginBase {
    options: Record<string, unknown>;
    app: Record<string, unknown>;
    pluginSettingsManager: Record<string, unknown>;

    constructor(options: Record<string, unknown>, app: Record<string, unknown>) {
      this.options = options;
      this.app = app;
      this.pluginSettingsManager = (app.pluginSettingsManager as Record<string, unknown>) || {};
    }

    t(text: string) {
      return text;
    }
  }

  class MockWorkflowInstruction {}

  return {
    spaceApi,
    collectionApi,
    aiApi,
    navigate,
    getRoutePath,
    flowContextT,
    apiClient,
    t,
    MockPluginBase,
    MockWorkflowInstruction,
  };
});

vi.mock('@nocobase/client-v2', () => ({
  Plugin: mocks.MockPluginBase,
  useApp: () => ({
    apiClient: mocks.apiClient,
    router: { navigate: mocks.navigate },
    pluginSettingsManager: { getRoutePath: mocks.getRoutePath },
    flowEngine: { context: { t: mocks.flowContextT } },
  }),
}));

vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: mocks.MockWorkflowInstruction,
  NodeDefaultView: () => null,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

describe('client-v2 BuildUITemplateManager & PluginBuildUiTemplateClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads spaces, renders workflow execution tag, and navigates to template libraries', async () => {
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
            executionId: 42,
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
    mocks.collectionApi.list.mockResolvedValue({ data: { data: [{ name: 'users', title: '{{t("Users")}}' }] } });
    mocks.aiApi.listLLMServices.mockResolvedValue({ data: { data: [{ name: 'openai', title: 'OpenAI' }] } });

    render(
      <App>
        <BuildUITemplateManager />
      </App>,
    );

    expect(await screen.findByText('Order Block Space')).toBeTruthy();
    expect(await screen.findByText('Order Popup Space')).toBeTruthy();
    expect(screen.getByText('Workflow Execution: #42')).toBeTruthy();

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

  it('filters out Build UI Template runs, Build Guide, FlowModel, hidden, and system collections', () => {
    const rawCollections = [
      { name: 'aiBuildGuideRuns', title: 'Guide Runs' },
      { name: 'aiBuildGuideSpaces', title: 'Guide Spaces' },
      { name: 'aiBuildUiTemplateSpaces', title: 'Template Spaces' },
      { name: 'aiBuildUiTemplateRuns', title: 'Template Runs' },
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
    expect(selectable.some((c) => c.name.startsWith('aiBuildUiTemplate'))).toBe(false);
    expect(selectable.some((c) => c.name === 'business_col_22')).toBe(true);

    expect(
      resolveCollectionTitle('{{t("Users")}}', { flowEngine: { context: { t: mocks.flowContextT } } }, mocks.t),
    ).toBe('Người dùng');
    expect(resolveCollectionTitle('{{t("Roles", { ns: "acl" })}}', {}, (key) => `Translated:${key}`)).toBe(
      'Translated:Roles',
    );
    expect(resolveCollectionTitle('Orders', {}, mocks.t)).toBe('Orders');

    const fallbackPopupRoute = resolveTemplateLibraryRoutePath({}, 'popup');
    expect(fallbackPopupRoute.routePath).toBe('/admin/settings/ui-templates/popup');
  });

  it('registers workflow instruction, client-v2 settings menu, tab loader, setPluginSettingsLink, and preserves v1 -> v2 re-export', async () => {
    expect(LegacyReExportedManager).toBe(BuildUITemplateManager);

    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const setPluginSettingsLink = vi.fn();
    const registerInstruction = vi.fn();

    const plugin = new PluginBuildUiTemplateClient(
      { name: 'plugin-build-ui-template', packageName: 'plugin-build-ui-template' } as never,
      {
        pm: {
          get: (name: string) => (name === 'workflow' ? { registerInstruction } : undefined),
        },
        pluginSettingsManager: {
          addMenuItem,
          addPageTabItem,
          setPluginSettingsLink,
        },
      } as never,
    );

    await plugin.load();

    expect(registerInstruction).toHaveBeenCalledWith(BUILD_UI_TEMPLATE_INSTRUCTION_KEY, BuildUiTemplateInstructionV2);

    const instructionInstance = new BuildUiTemplateInstructionV2();
    expect(instructionInstance.type).toBe(BUILD_UI_TEMPLATE_INSTRUCTION_KEY);
    const loadedFieldset = await instructionInstance.FieldsetLoader();
    expect(loadedFieldset.default).toBe(BuildUiTemplateNodeFieldset);

    render(<BuildUiTemplateNodeFieldset />);
    expect(
      screen.getByText(
        'This node is managed by Build UI Template to execute queued UI template generation runs across cluster workers. No manual configuration is required.',
      ),
    ).toBeTruthy();

    expect(addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'ai-build-ui-template',
        aclSnippet: 'pm.ai-build-ui-template',
      }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({
        menuKey: 'ai-build-ui-template',
        key: 'index',
        aclSnippet: 'pm.ai-build-ui-template',
      }),
    );

    const tabConfig = addPageTabItem.mock.calls[0]?.[0] as {
      componentLoader: () => Promise<{ default: unknown }>;
    };
    const loadedModule = await tabConfig.componentLoader();
    expect(loadedModule.default).toBe(BuildUITemplateManager);

    expect(setPluginSettingsLink).toHaveBeenCalledWith('plugin-build-ui-template', 'ai-build-ui-template');
    expect(setPluginSettingsLink).toHaveBeenCalledWith('build-ui-template', 'ai-build-ui-template');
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
