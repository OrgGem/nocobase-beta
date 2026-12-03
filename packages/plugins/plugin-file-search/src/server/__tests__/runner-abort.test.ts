/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { expect, it } from 'vitest';
import type { Application } from '@nocobase/server';
import { PageIndexRunnerService } from '../services/pageindex-runner';

it('terminates the executable when its workflow is canceled', async () => {
  const runner = new PageIndexRunnerService({} as Application) as unknown as {
    runProcess(command: string, args: string[], options: { timeoutMs: number; signal: AbortSignal }): Promise<unknown>;
  };
  const controller = new AbortController();
  const work = runner.runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    timeoutMs: 10_000,
    signal: controller.signal,
  });
  const failure = expect(work).rejects.toThrow('Workflow canceled');
  controller.abort(new Error('Workflow canceled'));
  await failure;
});
