// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCodeModePreflight } from '../CodeModeConsent';
import { createChatBoxRuntime } from '../../../../../@nocobase/plugin-ai/src/client-v2/ai-employees/chatbox/stores/runtime';
import type { ChatBoxRuntime } from '@nocobase/plugin-ai/client-v2';

const fixtures = vi.hoisted(() => ({
  app: {} as { apiClient: { axios: AxiosInstance; request(config: AxiosRequestConfig): Promise<unknown> } },
  t: (text: string) => text,
}));
vi.mock('@nocobase/client-v2', () => ({ useApp: () => fixtures.app }));
vi.mock('@nocobase/flow-engine', async () => ({
  ...(await vi.importActual<typeof import('@formily/reactive')>('@formily/reactive')),
  observer: (component: unknown) => component,
  useFlowContext: () => ({}),
}));
vi.mock('@nocobase/plugin-ai/client-v2', () => ({ getGlobalChatBoxRuntime: () => undefined }));
vi.mock('../../skill-hub/locale', () => ({ useT: () => fixtures.t }));

function Gate({ runtimes }: { runtimes?: () => ChatBoxRuntime[] }) {
  return useCodeModePreflight(runtimes);
}
let grants: number;
let sends: number;
let enabled: boolean;
beforeEach(() => {
  grants = 0;
  sends = 0;
  enabled = false;
  const instance = axios.create({
    adapter: async (config) => {
      const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
      if (config.url === 'agentCodeMode:grant') {
        grants++;
        enabled = true;
      }
      if (config.url === 'aiConversations:sendMessages') sends++;
      const data =
        config.url === 'agentCodeMode:preview'
          ? {
              items: [
                {
                  path: ['root', 'specialist', 'reader'],
                  digest: body.sessionId,
                  enabled,
                  tools: [{ name: 'dataSourceQuery', permission: 'ASK' }],
                },
              ],
            }
          : {};
      return { status: 200, statusText: 'OK', config, headers: {}, data: { data } };
    },
  });
  fixtures.app = { apiClient: { axios: instance, request: (config) => instance.request(config) } };
});
afterEach(cleanup);
const send = (signal?: AbortSignal) =>
  fixtures.app.apiClient.request({
    url: 'aiConversations:sendMessages',
    method: 'post',
    data: { sessionId: 'owned-chat' },
    signal,
  });

describe('Code Mode Allow once preflight', () => {
  it('waits for explicit Allow before sending, then reuses server consent', async () => {
    render(<Gate />);
    let request: Promise<unknown>;
    await act(async () => {
      request = send();
    });
    await screen.findByText('Allow in this conversation');
    expect(grants).toBe(0);
    expect(sends).toBe(0);
    await act(async () => {
      fireEvent.click(screen.getByText('Allow in this conversation'));
      await request;
    });
    expect(grants).toBe(1);
    expect(sends).toBe(1);
    await act(async () => {
      await send();
    });
    expect(grants).toBe(1);
    expect(sends).toBe(2);
  });
  it('Cancel never grants consent or sends the root turn', async () => {
    render(<Gate />);
    const result = send().catch((error) => error);
    await screen.findByText('Allow in this conversation');
    fireEvent.click(screen.getByText('Cancel'));
    expect(axios.isCancel(await result)).toBe(true);
    expect(grants).toBe(0);
    expect(sends).toBe(0);
  });
  it('aborting a pending prompt closes it without replay or grant', async () => {
    render(<Gate />);
    const controller = new AbortController();
    const result = send(controller.signal).catch((error) => error);
    await screen.findByText('Allow in this conversation');
    await act(async () => controller.abort());
    expect(axios.isCancel(await result)).toBe(true);
    await waitFor(() => expect(screen.queryByText('Allow in this conversation')).toBeNull());
    expect(grants).toBe(0);
    expect(sends).toBe(0);
  });

  it('clears only the canceled request placeholder and preserves the config for native notification suppression', async () => {
    const runtime = createChatBoxRuntime();
    const controller = new AbortController();
    const store = runtime.chatMessageModel;
    store.setSessionAbortController('owned-chat', controller);
    store.setSessionResponseLoading('owned-chat', true);
    store.addSessionMessage('owned-chat', { key: 'user', role: 'user', content: { type: 'text', content: 'Read' } });
    store.addSessionMessage('owned-chat', {
      key: 'placeholder',
      role: 'reader',
      content: { type: 'text', content: '' },
      loading: true,
    });
    render(<Gate runtimes={() => [runtime]} />);
    const result = send(controller.signal).catch((error) => error);
    await screen.findByText('Allow in this conversation');
    fireEvent.click(screen.getByText('Cancel'));
    const error = await result;
    expect(axios.isAxiosError(error) && error.config?.signal).toBe(controller.signal);
    expect(store.sessions['owned-chat'].messages.map((message) => message.key)).toEqual(['user']);
    expect(store.sessions['owned-chat'].responseLoading).toBe(false);
    expect(grants).toBe(0);
    expect(sends).toBe(0);
  });

  it('does not clear a newer request in the same session when an old dialog is canceled', async () => {
    const runtime = createChatBoxRuntime();
    const controller = new AbortController();
    const store = runtime.chatMessageModel;
    store.setSessionAbortController('owned-chat', controller);
    store.addSessionMessage('owned-chat', {
      key: 'old',
      role: 'reader',
      content: { type: 'text', content: '' },
      loading: true,
    });
    render(<Gate runtimes={() => [runtime]} />);
    const result = send(controller.signal).catch((error) => error);
    await screen.findByText('Allow in this conversation');
    store.setSessionAbortController('owned-chat', new AbortController());
    store.setSessionResponseLoading('owned-chat', true);
    fireEvent.click(screen.getByText('Cancel'));
    await result;
    expect(store.sessions['owned-chat'].messages.map((message) => message.key)).toEqual(['old']);
    expect(store.sessions['owned-chat'].responseLoading).toBe(true);
  });
});
