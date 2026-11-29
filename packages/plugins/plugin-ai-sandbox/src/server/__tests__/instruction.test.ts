/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import SandboxInstruction from '../instruction';
import { executeRemote } from '../runner-client';

vi.mock('@nocobase/plugin-workflow', () => ({
  Instruction: class {
    constructor(public workflow: unknown) {}
  },
  JOB_STATUS: { RESOLVED: 1, ERROR: -1 },
}));
vi.mock('../runner-client', () => ({ executeRemote: vi.fn() }));

const remote = vi.mocked(executeRemote);
const flow = { app: { i18n: { t: (key: string) => key } } } as unknown as ConstructorParameters<
  typeof SandboxInstruction
>[0];
const node = {
  id: 1,
  config: { language: 'python', code: 'result=input', arguments: [{ name: 'rows', value: 'workflow-variable' }] },
} as unknown as Parameters<SandboxInstruction['run']>[0];
beforeEach(() => {
  remote.mockReset();
});

describe('workflow sandbox instruction', () => {
  it('passes resolved input values, fixed code and cancellation signal to the runner', async () => {
    const signal = new AbortController().signal;
    const parser = vi.fn(() => [{ name: 'rows', value: [1, 2] }]);
    const processor = { getParsedValue: parser, logger: { error: vi.fn() } } as unknown as Parameters<
      SandboxInstruction['run']
    >[2];
    remote.mockResolvedValue({ ok: true, result: 3, stdout: '', stderr: '', files: [] });
    const result = await new SandboxInstruction(flow).run(node, null, processor, { signal });
    expect(result.status).toBe(1);
    expect(parser).toHaveBeenCalledWith(node.config.arguments, node.id);
    expect(remote).toHaveBeenCalledWith(
      'python',
      { code: 'result=input', input: { rows: [1, 2] }, timeoutMs: 30000 },
      expect.any(Object),
      signal,
    );
  });
  it('fails the node on guest failure and does not execute duplicate input arguments', async () => {
    const processor = { getParsedValue: () => [], logger: { error: vi.fn() } } as unknown as Parameters<
      SandboxInstruction['run']
    >[2];
    remote.mockResolvedValue({ ok: false, result: null, stdout: '', stderr: '', files: [], error: 'code failed' });
    expect((await new SandboxInstruction(flow).run(node, null, processor)).status).toBe(-1);
    remote.mockClear();
    processor.getParsedValue = () => [
      { name: 'rows', value: 1 },
      { name: 'rows', value: 2 },
    ];
    expect((await new SandboxInstruction(flow).run(node, null, processor)).status).toBe(-1);
    expect(remote).not.toHaveBeenCalled();
  });
});
