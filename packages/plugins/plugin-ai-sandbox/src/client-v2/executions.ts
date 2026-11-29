/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ToolsOptions } from '@nocobase/client-v2';
import { NS, type SandboxResult } from '../shared/protocol';
import { runBrowserPython } from './browser-runner';

export type BrowserExecution = {
  id: string;
  running: boolean;
  controller: AbortController;
  result?: SandboxResult;
  error?: string;
};
let executions: BrowserExecution[] = [];
const listeners = new Set<() => void>();
export const getExecutions = () => executions;
export function subscribeExecutions(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notify() {
  for (const listener of listeners) listener();
}

export const invokeBrowser: NonNullable<ToolsOptions['invoke']> = async (app, params: unknown) => {
  const t = (key: string) => app.i18n.t(key, { ns: NS });
  if (executions.some((item) => item.running))
    return { status: 'error', content: t('A browser sandbox is already running') };
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  const execution: BrowserExecution = { id, running: true, controller: new AbortController() };
  executions = [execution, ...executions.slice(0, 4)];
  notify();
  try {
    const frameUrl = app.apiClient.axios.getUri({ url: 'aiSandbox:asset', params: { name: 'frame.html', v: '0.1.0' } });
    const result = await runBrowserPython(frameUrl, params, { signal: execution.controller.signal });
    execution.result = result;
    return {
      status: result.ok ? 'success' : 'error',
      content: JSON.stringify({
        executionId: execution.id,
        runtime: 'micropython-1.29.0-6',
        location: 'browser',
        ...result,
        files: result.files.map((file) => ({ name: file.name, available: 'current browser tab only' })),
      }),
    };
  } catch (error) {
    execution.error = error instanceof Error ? error.message : 'Sandbox worker failed';
    return { status: 'error', content: t(execution.error) };
  } finally {
    execution.running = false;
    executions = [...executions];
    notify();
  }
};

export function clearExecutions() {
  for (const execution of executions) execution.controller.abort();
  executions = [];
  notify();
}
