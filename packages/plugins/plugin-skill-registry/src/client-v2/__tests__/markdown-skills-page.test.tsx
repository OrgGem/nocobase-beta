/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MarkdownSkillsPage from '../pages/MarkdownSkillsPage';

const mocks = vi.hoisted(() => ({ request: vi.fn(), toErrMessages: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => ({ api: mocks, message: mocks }),
}));
vi.mock('../permissions', () => ({ useSkillRegistryPermissions: () => ({ canMarkdown: true }) }));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('../pages/MarkdownSkillDetail', () => ({ MarkdownSkillDetailDrawer: () => null }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const publishedSkill = {
  id: 'skill-42',
  namespace: 'smoke',
  slug: 'test',
  displayName: 'Fixture',
  content: 'Before',
  visibility: 'shared',
  status: 'published',
  packageId: '42',
};

it('submits the Markdown skill identifier when editing an existing skill', async () => {
  mocks.request.mockImplementation(async ({ url }: { url: string }) => ({
    data: {
      data:
        url === 'skillRegistryAdmin:listMyMarkdownSkills'
          ? [
              {
                id: 'skill-42',
                namespace: 'smoke',
                slug: 'test',
                displayName: 'Fixture',
                content: 'Before',
                visibility: 'private',
                status: 'draft',
                tags: [],
              },
            ]
          : [],
    },
  }));
  render(<MarkdownSkillsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(mocks.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'skillRegistryAdmin:updateMarkdown',
        method: 'post',
        data: expect.objectContaining({ markdownSkillId: 'skill-42', content: 'Before' }),
      }),
    ),
  );
  expect(mocks.error).not.toHaveBeenCalled();
});

it('only searches users for published shared skills and serializes each search field separately', async () => {
  mocks.request.mockImplementation(async ({ url }: { url: string }) => ({
    data: {
      data:
        url === 'skillRegistryAdmin:listMyMarkdownSkills'
          ? [
              publishedSkill,
              { ...publishedSkill, id: 'draft', status: 'draft' },
              { ...publishedSkill, id: 'private', visibility: 'private' },
            ]
          : [],
    },
  }));
  render(<MarkdownSkillsPage />);
  const share = await screen.findByRole('button', { name: 'Share' });
  expect(mocks.request).not.toHaveBeenCalledWith(expect.objectContaining({ url: 'users:list' }));
  fireEvent.click(share);
  fireEvent.change(await screen.findByPlaceholderText('Search users'), { target: { value: ' test ' } });
  await waitFor(() => {
    const request = mocks.request.mock.calls.find(([call]) => call.url === 'users:list' && call.params.filter)?.[0];
    expect(request?.params.page).toBe(1);
    expect(JSON.parse(request.params.filter)).toEqual({
      $or: [{ nickname: { $includes: 'test' } }, { email: { $includes: 'test' } }, { username: { $includes: 'test' } }],
    });
  });
});

it('locks a published identity and warns about revoked shares when editing visibility', async () => {
  mocks.request.mockResolvedValue({ data: { data: [publishedSkill] } });
  render(<MarkdownSkillsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect((await screen.findByPlaceholderText<HTMLInputElement>('acme')).disabled).toBe(true);
  expect(screen.getByPlaceholderText<HTMLInputElement>('my-skill').disabled).toBe(true);
  expect(screen.getByText('Saving as private revokes all existing shares immediately.')).toBeTruthy();
});

it('keeps the publish dialog open with a useful message when a version cannot be reused', async () => {
  mocks.request.mockImplementation(async ({ url }: { url: string }) => {
    if (url === 'skillRegistryAdmin:publishMarkdown') throw new Error('Conflict');
    return { data: { data: [publishedSkill] } };
  });
  mocks.toErrMessages.mockReturnValue([{ code: 'VERSION_IMMUTABLE' }]);
  render(<MarkdownSkillsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText('1.0.0'), { target: { value: '1.0.0' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
  await waitFor(() =>
    expect(mocks.error).toHaveBeenCalledWith('This version cannot be reused. Publish with a new version number.'),
  );
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(mocks.success).not.toHaveBeenCalled();
});
