// SPDX-License-Identifier: Apache-2.0

import PluginWorkflowGitReviewClient from '../index';
import PluginWorkflowGitReviewClientV2 from '../../client-v2';

const runtimes = vi.hoisted(() => {
  class V1Instruction {}
  class V2Instruction {}
  const ExtendCollectionsProvider = () => null;
  return { V1Instruction, V2Instruction, ExtendCollectionsProvider };
});

vi.mock('@nocobase/client', () => ({ Plugin: class Plugin {}, lazy: () => () => null }));
vi.mock('@nocobase/client-v2', () => ({
  Plugin: class Plugin {},
  ExtendCollectionsProvider: runtimes.ExtendCollectionsProvider,
  useApp: () => ({ i18n: { t: (key: string) => key } }),
}));
vi.mock('@nocobase/plugin-workflow/client', () => ({ Instruction: runtimes.V1Instruction }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: runtimes.V2Instruction,
  NodeDefaultView: () => null,
  WorkflowTypedVariableInput: () => null,
}));
vi.mock('@ant-design/icons', () => ({
  BranchesOutlined: () => null,
  CloudUploadOutlined: () => null,
  FileDoneOutlined: () => null,
  RobotOutlined: () => null,
  SafetyCertificateOutlined: () => null,
}));
vi.mock('antd', () => ({
  Alert: () => null,
  Descriptions: Object.assign(() => null, { Item: () => null }),
  Form: { Item: () => null },
  Input: () => null,
  Space: () => null,
  Tag: () => null,
  Typography: { Text: () => null },
}));
vi.mock('../Approvals', () => ({ reviewApprovalTaskType: { key: 'git-review-approval' } }));
vi.mock('../../client-v2/Approvals', () => ({ reviewApprovalTaskType: { key: 'git-review-approval' } }));

function strictWorkflow(instructionBase: new (...args: never[]) => object) {
  const entries = new Map<string, object>();
  const groups = new Map<string, { key: string; label: string }>();
  const workflow = {
    entries,
    groups,
    instructions: { get: (type: string) => entries.get(type) },
    registerInstructionGroup: (key: string, group: { key: string; label: string }) => groups.set(key, group),
    registerInstruction: (type: string, instruction: object | (new (...args: never[]) => object)) => {
      const instance = typeof instruction === 'function' ? new instruction() : instruction;
      if (!(instance instanceof instructionBase)) throw new TypeError('invalid instruction type to register');
      entries.set(type, instance);
    },
    getInstruction: (type: string) => entries.get(type),
    registerTaskType: vi.fn(),
  };
  return workflow;
}

function pluginContext(workflow: ReturnType<typeof strictWorkflow>) {
  const collections = new Map<string, object>();
  const reloadCallbacks: Array<() => void> = [];
  const dataSource = {
    collectionManager: {
      getCollection: (name: string) => collections.get(name),
      addCollections: (items: Array<{ name: string }>) => {
        for (const item of items) collections.set(item.name, item);
      },
    },
    addReloadCallback: (callback: () => void) => reloadCallbacks.push(callback),
  };
  return {
    app: {
      pm: { get: vi.fn(() => workflow) },
      dataSourceManager: { getDataSource: vi.fn(() => dataSource) },
      addProvider: vi.fn(),
      pluginSettingsManager: { add: vi.fn(), addMenuItem: vi.fn(), addPageTabItem: vi.fn() },
    },
    t: (key: string) => key,
    pluginSettingsManager: { add: vi.fn(), addMenuItem: vi.fn(), addPageTabItem: vi.fn() },
    collections,
    reloadCallbacks,
  };
}

describe('Git Review workflow instruction runtime registration', () => {
  it('registers v1 instructions as v1 instances and keeps the native LLM fieldset', async () => {
    const workflow = strictWorkflow(runtimes.V1Instruction);
    const nativeLLM = new runtimes.V1Instruction() as InstanceType<typeof runtimes.V1Instruction> & {
      FieldsetLoader: () => Promise<{ default: () => null }>;
    };
    const nativeFieldset = async () => ({ default: () => null });
    nativeLLM.FieldsetLoader = nativeFieldset;
    workflow.entries.set('llm', nativeLLM);
    const context = pluginContext(workflow);

    await PluginWorkflowGitReviewClient.prototype.load.call(context as unknown as PluginWorkflowGitReviewClient);

    expect(context.collections.has('gitReviewRequests')).toBe(true);
    expect(context.collections.has('workflowGitReview')).toBe(true);
    expect(context.reloadCallbacks).toHaveLength(1);
    context.collections.delete('gitReviewRequests');
    context.collections.delete('workflowGitReview');
    context.reloadCallbacks[0]();
    expect(context.collections.has('gitReviewRequests')).toBe(true);
    expect(context.collections.has('workflowGitReview')).toBe(true);
    expect(workflow.registerTaskType).toHaveBeenCalledWith(
      'git-review-approval',
      expect.objectContaining({ key: 'git-review-approval' }),
    );

    expect([...workflow.entries.keys()].filter((type) => type.startsWith('git-review-'))).toEqual([
      'git-review-llm',
      'git-review-context',
      'git-review-result',
      'git-review-publish',
    ]);
    for (const type of ['git-review-llm', 'git-review-context', 'git-review-result', 'git-review-publish']) {
      expect(workflow.entries.get(type)).toBeInstanceOf(runtimes.V1Instruction);
    }
    expect((workflow.entries.get('git-review-llm') as typeof nativeLLM).FieldsetLoader).toBe(nativeFieldset);
    const v1ContextVars = (
      workflow.entries.get('git-review-context') as {
        useVariables: (node: { key: string; title: string }) => { children?: Array<{ value: string }> };
      }
    ).useVariables({ key: 'gr_context', title: 'Context' });
    expect(v1ContextVars.children?.map((item) => item.value)).toEqual([
      'approverIds',
      'diff',
      'numberedDiff',
      'instructions',
      'headSha',
      'baseSha',
      'branch',
      'targetType',
      'postMode',
      'repositoryId',
      'reviewId',
    ]);
    const v1ResultVars = (
      workflow.entries.get('git-review-result') as {
        useVariables: (node: { key: string; title: string }) => { children?: Array<{ value: string }> };
      }
    ).useVariables({ key: 'gr_result', title: 'Result' });
    expect(v1ResultVars.children?.map((item) => item.value)).toEqual([
      'markdown',
      'fingerprint',
      'verdict',
      'findingsCount',
      'limitationsCount',
    ]);
    const v1PublishVars = (
      workflow.entries.get('git-review-publish') as {
        useVariables: (node: { key: string; title: string }) => { children?: Array<{ value: string }> };
      }
    ).useVariables({ key: 'gr_publish', title: 'Publish' });
    expect(v1PublishVars.children?.map((item) => item.value)).toEqual([
      'fingerprint',
      'postMode',
      'publicationStatus',
      'postedNoteId',
    ]);
    expect(workflow.groups.get('git-review')).toEqual({
      key: 'git-review',
      label: expect.stringContaining('Git review'),
    });
  });

  it('keeps v2 instructions and manual approval on the v2 base class', async () => {
    const workflow = strictWorkflow(runtimes.V2Instruction);
    const nativeLLM = new runtimes.V2Instruction() as InstanceType<typeof runtimes.V2Instruction> & {
      FieldsetLoader: () => Promise<{ default: () => null }>;
    };
    const nativeFieldset = async () => ({ default: () => null });
    nativeLLM.FieldsetLoader = nativeFieldset;
    workflow.entries.set('llm', nativeLLM);
    const context = pluginContext(workflow);

    await PluginWorkflowGitReviewClientV2.prototype.load.call(context as unknown as PluginWorkflowGitReviewClientV2);

    expect(context.app.addProvider).toHaveBeenCalledWith(runtimes.ExtendCollectionsProvider, {
      collections: [
        expect.objectContaining({ name: 'gitReviewRequests', hidden: true }),
        expect.objectContaining({ name: 'workflowGitReview', hidden: true }),
      ],
    });

    for (const type of ['git-review-llm', 'git-review-context', 'git-review-result', 'git-review-publish', 'manual']) {
      expect(workflow.entries.get(type)).toBeInstanceOf(runtimes.V2Instruction);
    }
    for (const type of ['git-review-llm', 'git-review-context', 'git-review-result', 'git-review-publish']) {
      expect(typeof (workflow.entries.get(type) as { ComponentLoader?: unknown }).ComponentLoader).toBe('function');
    }
    expect((workflow.entries.get('git-review-llm') as typeof nativeLLM).FieldsetLoader).toBe(nativeFieldset);
    const v2ContextVars = (
      workflow.entries.get('git-review-context') as {
        useVariables: (node: { key: string; title: string }) => { children?: Array<{ value: string }> };
      }
    ).useVariables({ key: 'gr_context', title: 'Context' });
    expect(v2ContextVars.children?.map((item) => item.value)).toEqual([
      'approverIds',
      'diff',
      'numberedDiff',
      'instructions',
      'headSha',
      'baseSha',
      'branch',
      'targetType',
      'postMode',
      'repositoryId',
      'reviewId',
    ]);
    expect(workflow.registerTaskType).toHaveBeenCalledWith('git-review-approval', expect.any(Object));
    expect(context.pluginSettingsManager.addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'ci-deployment', showTabs: true }),
    );
    expect(context.pluginSettingsManager.addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({
        menuKey: 'ci-deployment',
        key: 'git-review-workflows',
        sort: 60,
        aclSnippet: 'pm.plugin-workflow-git-review.manage',
      }),
    );
  });
});
