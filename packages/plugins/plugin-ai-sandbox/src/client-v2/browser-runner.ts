/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { validateRequest, validateResult, type SandboxResult } from '../shared/protocol';

export async function runBrowserPython(
  frameUrl: string,
  value: unknown,
  options: { signal?: AbortSignal; bootTimeoutMs?: number } = {},
): Promise<SandboxResult> {
  const request = validateRequest(value);
  options.signal?.throwIfAborted();
  const url = new URL(frameUrl, location.href);
  if (url.origin !== location.origin) throw new Error('Invalid sandbox asset URL');
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts');
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.src = url.href;
    const channel = new MessageChannel();
    let settled = false;
    let ready = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error, result?: SandboxResult) => {
      if (settled) return;
      settled = true;
      channel.port1.postMessage({ type: 'cancel' });
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      window.removeEventListener('pagehide', abort);
      channel.port1.close();
      channel.port2.close();
      frame.remove();
      if (error) reject(error);
      else if (result) resolve(result);
    };
    const abort = () => finish(new Error('Sandbox execution cancelled'));
    timer = setTimeout(() => finish(new Error('Sandbox runtime failed to load')), options.bootTimeoutMs ?? 20_000);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data as { type?: string; value?: unknown; error?: unknown } | null;
      if (message?.type === 'ready' && !ready) {
        ready = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error('Sandbox execution timed out')), request.timeoutMs);
        channel.port1.postMessage({ type: 'run', request });
      } else if (message?.type === 'result' && ready) {
        try {
          finish(undefined, validateResult(message.value));
        } catch {
          finish(new Error('Invalid sandbox result'));
        }
      } else if (message?.type === 'failure') {
        finish(new Error('Sandbox worker failed'));
      }
    };
    frame.onload = () => frame.contentWindow?.postMessage({ type: 'sandbox:init' }, '*', [channel.port2]);
    frame.onerror = () => finish(new Error('Sandbox runtime failed to load'));
    options.signal?.addEventListener('abort', abort, { once: true });
    window.addEventListener('pagehide', abort, { once: true });
    document.body.appendChild(frame);
  });
}
