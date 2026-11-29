/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { validateRequest, validateResult, type SandboxResult } from '../shared/protocol';

export type RunnerConfig = { url?: string; token?: string };

export async function executeRemote(
  language: unknown,
  request: unknown,
  config: RunnerConfig,
  signal?: AbortSignal,
): Promise<SandboxResult> {
  if (language !== 'python' && language !== 'nodejs') throw new Error('Invalid sandbox language');
  const normalized = validateRequest(request, 120_000);
  if (!config.url || !config.token) throw new Error('Sandbox runner is not configured');
  const endpoint = new URL(config.url);
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new Error('Invalid sandbox runner URL');
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/v1/run';
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, normalized.timeoutMs + 15_000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...normalized, language }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error('Sandbox runner request failed');
    const reader = response.body.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 3_000_000) throw new Error('Invalid sandbox result');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return validateResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
