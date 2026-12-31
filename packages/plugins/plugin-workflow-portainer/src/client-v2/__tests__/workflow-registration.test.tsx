/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Form } from 'antd';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PluginWorkflowPortainerClient from '../../client';
import { PortainerEnvEditor } from '../components/PortainerEnvEditor';
import { formatBytes } from '../components/StackDetailDrawer';
import PluginWorkflowPortainerClientV2 from '../index';
import { INSTRUCTION_GROUP_KEY, INSTRUCTION_TYPES } from '../../shared/constants';
import { isWorkflowVariableValue } from '../../shared/env';

const runtimes = vi.hoisted(() => {
  class V1Instruction {}
  class V2Instruction {}
  const ExtendCollectionsProvider = () => null;
  const apiRequest = vi.fn(async () => ({ data: { data: [] } }));
  return { V1Instruction, V2Instruction, ExtendCollectionsProvider, apiRequest };
});

vi.mock('@nocobase/client', () => ({ Plugin: class Plugin {} }));
vi.mock('@nocobase/client-v2', () => ({
  Plugin: class Plugin {},
  ExtendCollectionsProvider: runtimes.ExtendCollectionsProvider,
  useApp: () => ({
    i18n: { t: (key: string) => key },
    apiClient: { request: runtimes.apiRequest },
  }),
}));
vi.mock('@nocobase/plugin-workflow/client', () => ({
  Instruction: runtimes.V1Instruction,
}));
// Intentionally omit `isWorkflowVariableValue` to match NocoBase 2.2.49 runtime exports.
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: runtimes.V2Instruction,
  NodeDefaultView: () => null,
  defaultFieldNames: { value: 'value', label: 'label', children: 'children' },
  WorkflowVariableInput: ({ placeholder }: { placeholder?: string }) => (
    <input data-placeholder={placeholder ?? ''} readOnly />
  ),
  WorkflowVariableTextArea: ({ placeholder }: { placeholder?: string }) => (
    <textarea data-placeholder={placeholder ?? ''} readOnly />
  ),
  WorkflowVariableJsonTextArea: ({ placeholder }: { placeholder?: string }) => (
    <textarea data-placeholder={placeholder ?? ''} readOnly />
  ),
  WorkflowVariableWrapper: ({
    value,
    onChange,
    render,
  }: {
    value?: unknown;
    onChange?: (val: unknown) => void;
    render: (props: { value?: unknown; onChange?: (val: unknown) => void }) => React.ReactNode;
  }) => <>{render({ value, onChange })}</>,
}));
vi.mock('@ant-design/icons', () => ({
  BranchesOutlined: () => null,
  CloudUploadOutlined: () => null,
  ClusterOutlined: () => null,
  ReloadOutlined: () => null,
  CloudDownloadOutlined: () => null,
  DeleteOutlined: () => null,
  PlusOutlined: () => null,
  CheckCircleOutlined: () => null,
  CloseCircleOutlined: () => null,
  CodeOutlined: () => null,
  FileTextOutlined: () => null,
  PauseCircleOutlined: () => null,
  PlayCircleOutlined: () => null,
  EyeOutlined: () => null,
}));

function createStrictWorkflow(baseClass: new (...args: never[]) => object) {
  const instructions = new Map<string, Record<string, unknown>>();
  const groups = new Map<string, { key: string; label: string }>();

  return {
    instructions,
    groups,
    registerInstructionGroup(key: string, group: { key: string; label: string }) {
      groups.set(key, group);
    },
    registerInstruction(type: string, ctorOrInstance: Record<string, unknown> | (new () => Record<string, unknown>)) {
      const instance = typeof ctorOrInstance === 'function' ? new ctorOrInstance() : ctorOrInstance;
      if (!(instance instanceof baseClass)) {
        throw new TypeError(`Instruction ${type} does not match runtime Instruction base class`);
      }
      instructions.set(type, instance);
    },
  };
}

describe('Portainer workflow dual-runtime client registration', () => {
  it('registers v1 instructions extending @nocobase/plugin-workflow/client Instruction and collection reload hook', async () => {
    const workflow = createStrictWorkflow(runtimes.V1Instruction);
    const collections = new Map<string, object>();
    const reloadCallbacks: Array<() => void> = [];
    const dataSource = {
      collectionManager: {
        getCollection: (name: string) => collections.get(name),
        addCollections: (items: Array<{ name: string }>) => {
          for (const item of items) collections.set(item.name, item);
        },
      },
      addReloadCallback: (cb: () => void) => reloadCallbacks.push(cb),
    };

    const pluginCtx = {
      app: {
        pm: { get: vi.fn(() => workflow) },
        dataSourceManager: { getDataSource: vi.fn(() => dataSource) },
        pluginSettingsManager: { add: vi.fn() },
      },
      t: (key: string) => key,
    };

    await PluginWorkflowPortainerClient.prototype.load.call(pluginCtx as unknown as PluginWorkflowPortainerClient);

    expect(collections.has('portainerInstances')).toBe(true);
    expect(collections.has('portainerGitPipelines')).toBe(true);
    expect(collections.has('portainerGitPipelineRuns')).toBe(true);
    collections.delete('portainerInstances');
    reloadCallbacks[0]();
    expect(collections.has('portainerInstances')).toBe(true);

    expect(workflow.groups.has(INSTRUCTION_GROUP_KEY)).toBe(true);
    expect(workflow.instructions.has(INSTRUCTION_TYPES.redeploy)).toBe(true);
    expect(workflow.instructions.has(INSTRUCTION_TYPES.control)).toBe(true);
    expect(workflow.instructions.has(INSTRUCTION_TYPES.gitPipeline)).toBe(true);
    expect(pluginCtx.app.pluginSettingsManager.add).toHaveBeenCalledWith(
      'plugin-workflow-portainer',
      expect.objectContaining({
        isTopLevel: false,
        hidden: true,
        hideInMenu: true,
        link: '/admin/settings/ci-deployment/git-pipelines',
      }),
    );
    expect(pluginCtx.app.pluginSettingsManager.add).toHaveBeenCalledWith(
      'workflow-portainer',
      expect.objectContaining({
        isTopLevel: false,
        hidden: true,
        hideInMenu: true,
        link: '/admin/settings/ci-deployment/git-pipelines',
      }),
    );

    const redeployInst = workflow.instructions.get(INSTRUCTION_TYPES.redeploy) as {
      useVariables: (node: { key: string; title: string }) => { children: Array<{ value: string }> };
    };
    const vars = redeployInst.useVariables({ key: 'build_node', title: 'Build Stack' });
    const childKeys = vars.children.map((item) => item.value);
    expect(childKeys).toContain('stackId');
    expect(childKeys).toContain('endpointId');
    expect(childKeys).toContain('healthy');
    expect(childKeys).toContain('appliedEnv');
  });

  it('registers v2 instructions extending @nocobase/plugin-workflow/client-v2 Instruction and settings page', async () => {
    const workflow = createStrictWorkflow(runtimes.V2Instruction);
    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();

    const pluginCtx = {
      app: {
        pm: { get: vi.fn(() => workflow) },
        addProvider: vi.fn(),
      },
      pluginSettingsManager: {
        addMenuItem,
        addPageTabItem,
      },
      t: (key: string) => key,
    };

    await PluginWorkflowPortainerClientV2.prototype.load.call(pluginCtx as unknown as PluginWorkflowPortainerClientV2);

    expect(pluginCtx.app.addProvider).toHaveBeenCalledWith(runtimes.ExtendCollectionsProvider, {
      collections: [
        expect.objectContaining({ name: 'portainerInstances' }),
        expect.objectContaining({ name: 'portainerGitPipelines' }),
        expect.objectContaining({ name: 'portainerGitPipelineRuns' }),
      ],
    });
    expect(workflow.instructions.get(INSTRUCTION_TYPES.redeploy)).toBeInstanceOf(runtimes.V2Instruction);
    expect(workflow.instructions.get(INSTRUCTION_TYPES.control)).toBeInstanceOf(runtimes.V2Instruction);
    const gitPipeInst = workflow.instructions.get(INSTRUCTION_TYPES.gitPipeline) as {
      isAvailable: () => boolean;
      useVariables: (node: { key: string; title: string }) => { children: Array<{ value: string }> };
    };
    expect(gitPipeInst).toBeInstanceOf(runtimes.V2Instruction);
    expect(gitPipeInst.isAvailable()).toBe(false);
    expect(gitPipeInst.useVariables({ key: 'pipe', title: 'Pipeline' }).children.map((c) => c.value)).toContain(
      'buildResult',
    );
    expect(addMenuItem).toHaveBeenCalledTimes(1);
    expect(addMenuItem).toHaveBeenCalledWith({
      key: 'ci-deployment',
      title: 'CI & Deployment',
      icon: 'CloudServerOutlined',
      showTabs: true,
    });
    expect(addPageTabItem).toHaveBeenCalledTimes(4);
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({ menuKey: 'ci-deployment', key: 'git-pipelines', sort: 70 }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({ menuKey: 'ci-deployment', key: 'instances', sort: 80 }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({ menuKey: 'ci-deployment', key: 'containers', sort: 90 }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({ menuKey: 'ci-deployment', key: 'images', sort: 100 }),
    );
  });

  it('loads and renders RedeployFieldset and ControlFieldset without relying on upstream isWorkflowVariableValue', async () => {
    expect(isWorkflowVariableValue('{{$context.data.stackId}}')).toBe(true);
    expect(isWorkflowVariableValue('  {{ $jobsMapByNodeKey.n1.endpointId }} ')).toBe(true);
    expect(isWorkflowVariableValue(42)).toBe(false);
    expect(isWorkflowVariableValue('plain-text')).toBe(false);

    const workflow = createStrictWorkflow(runtimes.V2Instruction);
    const pluginCtx = {
      app: {
        pm: { get: vi.fn(() => workflow) },
        addProvider: vi.fn(),
      },
      pluginSettingsManager: {
        addMenuItem: vi.fn(),
        addPageTabItem: vi.fn(),
      },
      t: (key: string) => key,
    };

    await PluginWorkflowPortainerClientV2.prototype.load.call(pluginCtx as unknown as PluginWorkflowPortainerClientV2);

    const redeployInst = workflow.instructions.get(INSTRUCTION_TYPES.redeploy) as {
      FieldsetLoader: () => Promise<{ default: React.ComponentType }>;
    };
    const controlInst = workflow.instructions.get(INSTRUCTION_TYPES.control) as {
      FieldsetLoader: () => Promise<{ default: React.ComponentType }>;
    };

    const { default: RedeployFieldset } = await redeployInst.FieldsetLoader();
    const { default: ControlFieldset } = await controlInst.FieldsetLoader();

    const redeployHtml = renderToStaticMarkup(
      <Form
        initialValues={{
          config: {
            mode: 'stack',
            instanceId: 3,
            endpointId: '{{$context.data.endpointId}}',
            stackId: '{{$context.data.gitStackId}}',
            envStrategy: 'merge',
            envPairs: [{ name: 'IMAGE_TAG', value: '{{$context.data.imageTag}}', secret: false }],
          },
        }}
      >
        <RedeployFieldset />
      </Form>,
    );
    expect(redeployHtml).toContain('Execution mode');
    expect(redeployHtml).toContain('Target Stack');
    expect(redeployHtml).toContain('Environment merge strategy');

    const controlHtml = renderToStaticMarkup(
      <Form
        initialValues={{
          config: {
            action: 'inspect',
            instanceId: 3,
            endpointId: 1,
            stackId: 2,
          },
        }}
      >
        <ControlFieldset />
      </Form>,
    );
    expect(controlHtml).toContain('Stack operation');
    expect(controlHtml).toContain('Target Stack');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(104857600)).toBe('100 MB');
  });

  it('falls back to loading variable names only when getStackDetail(includeValues=true) returns 403', async () => {
    runtimes.apiRequest.mockReset();
    runtimes.apiRequest.mockRejectedValueOnce({ response: { status: 403 } }).mockResolvedValueOnce({
      data: {
        data: {
          env: [
            { name: 'IMAGE_TAG', value: '', sensitive: false },
            { name: 'DB_PASSWORD', value: '', sensitive: true },
          ],
        },
      },
    } as never);

    let formRef: ReturnType<typeof Form.useForm>[0] | undefined;
    function Harness() {
      const [form] = Form.useForm();
      formRef = form;
      return (
        <Form form={form}>
          <PortainerEnvEditor
            stackContext={{
              instanceId: 1,
              stack: { id: 20, name: 'app', endpointId: 2, type: 2, status: 1, isGitStack: false, envCount: 2 },
            }}
          />
        </Form>
      );
    }

    try {
      render(<Harness />);
      fireEvent.click(screen.getByRole('button', { name: 'Load Env from Stack' }));
      await waitFor(() => {
        expect(runtimes.apiRequest).toHaveBeenCalledTimes(2);
      });
      expect(runtimes.apiRequest).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          url: 'portainerWorkflow:getStackDetail',
          params: { instanceId: 1, stackId: 20, includeValues: true },
        }),
      );
      expect(runtimes.apiRequest).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          url: 'portainerWorkflow:getStackDetail',
          params: { instanceId: 1, stackId: 20 },
        }),
      );
      await waitFor(() => {
        expect(formRef?.getFieldValue(['config', 'envPairs'])).toEqual([
          { name: 'IMAGE_TAG', value: '', secret: false },
        ]);
      });
    } finally {
      cleanup();
    }
  });
});
