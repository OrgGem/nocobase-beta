/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MarkdownSkillsPage from '../pages/MarkdownSkillsPage';

const mocks = vi.hoisted(() => ({ request: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('@nocobase/flow-engine', () => ({
  useFlowContext: () => ({ api: { request: mocks.request }, message: mocks }),
}));
vi.mock('../permissions', () => ({ useSkillRegistryPermissions: () => ({ canMarkdown: true }) }));
vi.mock('../locale', () => ({ useT: () => (key: string) => key }));
vi.mock('../pages/MarkdownSkillDetail', () => ({ MarkdownSkillDetailDrawer: () => null }));
afterEach(cleanup);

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
  fireEvent.click(await screen.findByRole('button', { name: 'Edit', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save', exact: true }));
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
