/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { executeSkillRemote, type SkillRequest } from '../skill-runner';

const request: SkillRequest = {
  language: 'node',
  code: 'console.log(1)',
  inputArgs: { title: 'Việt Nam' },
  files: [],
  timeoutSeconds: 1,
  maxOutputSizeMb: 2,
};
const config = { url: 'https://sandbox.internal', token: 'server-secret' };
const result = {
  success: true,
  stdout: 'ok',
  stderr: '',
  durationMs: 1,
  files: [{ name: 'nested/report.txt', base64: 'b2s=' }],
};
afterEach(() => {
  vi.unstubAllGlobals();
});

it('sends legacy inputs to the authenticated skill endpoint and validates artifacts', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(result)));
  vi.stubGlobal('fetch', fetch);
  expect(await executeSkillRemote(request, config)).toEqual(result);
  const [url, options] = fetch.mock.calls[0];
  expect(String(url)).toBe('https://sandbox.internal/v1/skill');
  expect(options.headers.Authorization).toBe('Bearer server-secret');
  expect(options.redirect).toBe('error');
  expect(JSON.parse(options.body)).toEqual(request);
});
it('rejects an unsafe artifact returned by the runner before writing any file', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...result, files: [{ name: '../escape', base64: '' }] }))),
  );
  await expect(executeSkillRemote(request, config)).rejects.toThrow('Invalid skill file');
});
it('does not dispatch an already cancelled call or an unconfigured runner', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  controller.abort();
  await expect(executeSkillRemote(request, config, controller.signal)).rejects.toThrow();
  await expect(executeSkillRemote(request, {})).rejects.toThrow('not configured');
  expect(fetch).not.toHaveBeenCalled();
});
