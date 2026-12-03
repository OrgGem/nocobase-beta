/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { message } from 'antd';
import { SkillTestPanel as LegacyPanel } from '../skill-hub/components/SkillTestPanel';
import { SkillTestPanel as ModernPanel } from '../../client-v2/skill-hub/components/SkillTestPanel';
import { FileLinkList } from '../../client-v2/skill-hub/components/FileLinkList';

const request = vi.fn();
vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({ apiClient: { request }, i18n: { t: (key: string) => key } }),
}));

const filename = 'Báo cáo #1 & 2.json';
beforeEach(() => {
  request.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['legacy', LegacyPanel],
  ['v2', ModernPanel],
] as const)(
  'downloads the original bytes and filename with the active API client in the %s Test Panel',
  async (_lane, Panel) => {
    const blob = new Blob(['[{"ok":true}]'], { type: 'application/json' });
    request.mockResolvedValueOnce({ data: { data: { status: 'succeeded', execId: 27, files: [{ name: filename }] } } });
    request.mockResolvedValueOnce({ data: blob });
    const createObjectURL = vi.fn(() => 'blob:skill-output');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe('blob:skill-output');
      expect(this.download).toBe(filename);
    });

    render(<Panel skill={{ id: 7, title: 'Data Transform' }} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    const file = await screen.findByRole('button', { name: filename });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(file);
    });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: 'skillHub:download',
        params: { execId: 27, filename },
        responseType: 'blob',
      }),
    );
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(click).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:skill-output');
  },
);

it('reports a denied download without saving an error response as a file', async () => {
  request.mockRejectedValueOnce(new Error('Forbidden'));
  const error = vi.spyOn(message, 'error');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  render(<FileLinkList execId="27" files={[{ name: filename }]} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: filename }));
  });
  expect(error).toHaveBeenCalledOnce();
  expect(click).not.toHaveBeenCalled();
});
