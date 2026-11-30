// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewFlowsSettings } from '../components/ReviewFlows';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  const t = (key: string) => key;
  return {
    request,
    t,
    app: {
      apiClient: { request },
      getPublicPath: () => '/',
      router: { getBasename: () => '/' },
    },
  };
});

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => mocks.app,
  useACLContext: () => null,
  useACLRoleContext: () => ({
    parseAction: () => true,
    snippets: ['pm.*'],
    allowAll: true,
    resources: [],
  }),
  createAclSnippetAllow: () => () => true,
  getRouteRuntimeVersion: () => 'legacy',
  getV2EffectiveBasePath: () => '/',
  stripModernClientPrefix: (p: string) => p,
}));

vi.mock('../../client-v2/git-context-api', () => ({
  setCurrentGitRepository: vi.fn(),
}));

vi.mock('../locale', () => ({
  useT: () => mocks.t,
}));

describe('ReviewFlows UI — editing bound review flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('exposes AI employee, LLM service, model, prompt template, and instructions when editing a workflow-bound flow', async () => {
    mocks.request.mockImplementation(async ({ url, params }: { url: string; params?: { llmService?: string } }) => {
      if (url === 'gitRepositories:list') {
        return {
          data: {
            data: [{ id: 1, name: 'test-pretext', repoUrl: 'https://github.com/org/repo', localPath: 'repo' }],
          },
        };
      }
      if (url === 'gitReviewFlows:list') {
        return {
          data: {
            data: [
              {
                id: 7,
                name: 'Bound Review Flow',
                repositoryId: 1,
                enabled: true,
                triggerMode: 'both',
                reviewOnNewCommits: true,
                postMode: 'manual',
                aiEmployeeUsername: 'atlas',
                llmService: 'openai-main',
                model: 'gpt-4o',
                branchFilter: '^feature/',
                instructions: 'Focus on null safety',
                workflowId: 399737784107008,
                workflowKey: 'git-review-7',
              },
            ],
          },
        };
      }
      if (url === 'workflowGitReview:status') {
        return {
          data: {
            data: {
              flows: [
                {
                  flowId: 7,
                  template: 'full',
                  approverIds: [1],
                  workflowId: 399737784107008,
                  workflowKey: 'git-review-7',
                },
              ],
            },
          },
        };
      }
      if (url === 'users:list') {
        return {
          data: {
            data: [
              { id: 1, nickname: 'Gem Admin', email: 'zgem90@gmail.com' },
              { id: 2, nickname: 'Security Lead', email: 'sec@example.com' },
            ],
          },
        };
      }
      if (url === 'aiEmployees:listByUser') {
        return {
          data: {
            data: [
              { username: 'atlas', nickname: 'Atlas' },
              { username: 'sentinel', nickname: 'Sentinel' },
            ],
          },
        };
      }
      if (url === 'ai:listAllEnabledModels') {
        return {
          data: {
            data: [
              { llmService: 'openai-main', llmServiceTitle: 'OpenAI Main' },
              { llmService: 'anthropic-main', llmServiceTitle: 'Anthropic Main' },
            ],
          },
        };
      }
      if (url === 'ai:listModels') {
        if (params?.llmService === 'anthropic-main') {
          return { data: { data: [{ id: 'claude-sonnet-4' }] } };
        }
        return { data: { data: [{ id: 'gpt-4o' }, { id: 'gpt-4.1' }] } };
      }
      if (url === 'gitReviewFlows:update') {
        return { data: { data: { id: 7 } } };
      }
      return { data: { data: [] } };
    });

    render(<ReviewFlowsSettings />);

    const editButton = await screen.findByRole('button', { name: 'Edit Bound Review Flow' });
    fireEvent.click(editButton);

    const dialog = within(await screen.findByRole('dialog'));
    expect(
      await dialog.findByText(
        'Saving changes to AI employee, model, or post mode updates the bound workflow automatically',
      ),
    ).toBeInTheDocument();
    expect(dialog.getByRole('link', { name: 'Open workflow' })).toHaveAttribute(
      'href',
      '/admin/settings/workflow/workflows/399737784107008',
    );

    // Previously hidden fields + Starter template + Approvers must all be visible and pre-populated in Edit mode
    expect(await dialog.findByText('Atlas (@atlas)')).toBeInTheDocument();
    expect(await dialog.findByText('OpenAI Main')).toBeInTheDocument();
    expect(await dialog.findByText('gpt-4o')).toBeInTheDocument();
    expect(await dialog.findByText('Full')).toBeInTheDocument();
    expect(await dialog.findByText('Gem Admin')).toBeInTheDocument();
    expect(dialog.getByText('Prompt template')).toBeInTheDocument();

    const instructionsInput = dialog.getByPlaceholderText(
      'Extra guidance appended to every review prompt',
    ) as HTMLTextAreaElement;
    expect(instructionsInput).toBeVisible();
    expect(instructionsInput.value).toBe('Focus on null safety');

    // Change AI employee -> sentinel
    const aiEmployeeSelect = dialog.getByText('Atlas (@atlas)');
    fireEvent.mouseDown(aiEmployeeSelect);
    fireEvent.click(await screen.findByText('Sentinel (@sentinel)'));

    // Change LLM service -> anthropic-main (resets model) and select claude-sonnet-4
    const llmServiceSelect = dialog.getByText('OpenAI Main');
    fireEvent.mouseDown(llmServiceSelect);
    fireEvent.click(await screen.findByText('Anthropic Main'));

    const modelInput = dialog.getByLabelText('Model (optional)');
    fireEvent.mouseDown(modelInput);
    const modelOptions = await screen.findAllByText('claude-sonnet-4');
    const clickableModelOption =
      modelOptions.find((el) => el.classList.contains('ant-select-item-option-content')) ?? modelOptions[0];
    fireEvent.click(clickableModelOption);

    // Update instructions
    fireEvent.change(instructionsInput, { target: { value: 'Check SQL injection and auth boundaries' } });

    // Submit Edit modal
    fireEvent.click(dialog.getByRole('button', { name: 'OK' }));

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith({
        url: 'gitReviewFlows:update',
        method: 'post',
        params: { filterByTk: 7 },
        data: expect.objectContaining({
          name: 'Bound Review Flow',
          repositoryId: 1,
          aiEmployeeUsername: 'sentinel',
          llmService: 'anthropic-main',
          model: 'claude-sonnet-4',
          template: 'full',
          triggerMode: 'both',
          reviewOnNewCommits: true,
          postMode: 'manual',
          approverIds: [1],
          branchFilter: '^feature/',
          instructions: 'Check SQL injection and auth boundaries',
          enabled: true,
        }),
      });
    });
  });

  it('normalizes cleared LLM service and model overrides to null on update', async () => {
    mocks.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'gitRepositories:list') {
        return { data: { data: [] } };
      }
      if (url === 'gitReviewFlows:list') {
        return {
          data: {
            data: [
              {
                id: 9,
                name: 'Global Flow',
                repositoryId: null,
                enabled: true,
                triggerMode: 'manual',
                reviewOnNewCommits: false,
                postMode: 'auto',
                aiEmployeeUsername: 'atlas',
                llmService: 'openai-main',
                model: 'gpt-4o',
                branchFilter: null,
                instructions: 'Initial guidance',
                workflowId: 400001,
                workflowKey: 'git-review-9',
              },
            ],
          },
        };
      }
      if (url === 'workflowGitReview:status') {
        return {
          data: {
            data: {
              flows: [
                {
                  flowId: 7,
                  template: 'full',
                  approverIds: [1],
                  workflowId: 399737784107008,
                  workflowKey: 'git-review-7',
                },
              ],
            },
          },
        };
      }
      if (url === 'users:list') {
        return {
          data: {
            data: [
              { id: 1, nickname: 'Gem Admin', email: 'zgem90@gmail.com' },
              { id: 2, nickname: 'Security Lead', email: 'sec@example.com' },
            ],
          },
        };
      }
      if (url === 'aiEmployees:listByUser') {
        return { data: { data: [{ username: 'atlas', nickname: 'Atlas' }] } };
      }
      if (url === 'ai:listAllEnabledModels') {
        return { data: { data: [{ llmService: 'openai-main', llmServiceTitle: 'OpenAI Main' }] } };
      }
      if (url === 'ai:listModels') {
        return { data: { data: [{ id: 'gpt-4o' }] } };
      }
      if (url === 'gitReviewFlows:update') {
        return { data: { data: { id: 9 } } };
      }
      return { data: { data: [] } };
    });

    render(<ReviewFlowsSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Global Flow' }));
    const serviceLabel = await screen.findByText('OpenAI Main');
    const selectSelector = serviceLabel.closest('.ant-select');
    const clearButton = selectSelector?.querySelector('.ant-select-clear');
    expect(clearButton).toBeTruthy();
    if (clearButton) fireEvent.mouseDown(clearButton);

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith({
        url: 'gitReviewFlows:update',
        method: 'post',
        params: { filterByTk: 9 },
        data: expect.objectContaining({
          repositoryId: null,
          aiEmployeeUsername: 'atlas',
          llmService: null,
          model: null,
        }),
      });
    });
  });
});
