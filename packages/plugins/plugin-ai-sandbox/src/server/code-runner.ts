// SPDX-License-Identifier: Apache-2.0
import WebSocket from 'ws';

export type CodeRequest = { code: string; toolNames: string[]; timeoutMs: number };
export type CodeCall = { id: string; name: string; args: unknown };
export type CodeResult = { result: unknown; logs: string[]; timings?: Record<string, number> };
export type CodeInvoke = (call: CodeCall) => Promise<unknown>;
// This is a protocol allowlist, not an authorization decision. Keep raw errors on the host.
const errorCodes = new Set([
  'CODE_MODE_CONSENT_REQUIRED',
  'CODE_MODE_PERMISSION_DENIED',
  'CODE_MODE_PERMISSION_CHANGED',
  'CODE_MODE_TOOL_DENIED',
  'CODE_MODE_INVALID_ARGUMENTS',
  'CODE_MODE_READER_FAILED',
  'CODE_MODE_INVALID_RESULT',
  'CODE_MODE_LIMIT_EXCEEDED',
  'CODE_MODE_CANCELED',
  'CODE_MODE_AUDIT_FAILED',
  'CODE_MODE_MISSING_RETURN',
  'CODE_MODE_INVALID_CODE',
  'CODE_MODE_RUNTIME_ERROR',
  'CODE_MODE_UNAWAITED_CALLS',
  'CODE_MODE_EXECUTION_FAILED',
]);
function safeCode(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && errorCodes.has(code) ? code : 'CODE_MODE_EXECUTION_FAILED';
}

/** The application connects to the broker; the untrusted container never receives credentials or network access. */
export async function executeCodeRemote(
  request: CodeRequest,
  invoke: CodeInvoke,
  config: { url?: string; token?: string },
  signal?: AbortSignal,
): Promise<CodeResult> {
  signal?.throwIfAborted();
  if (!config.url || !config.token || config.token.length < 32) throw new Error('Code Mode runner is unavailable.');
  const url = new URL(config.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Code Mode runner URL.');
  }
  if (
    !request.code.trim() ||
    Buffer.byteLength(request.code) > 32768 ||
    request.timeoutMs > 30000 ||
    request.timeoutMs < 1
  ) {
    throw new Error('Invalid Code Mode request.');
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/v1/code`;
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${config.token}` },
      followRedirects: false,
      perMessageDeflate: false,
      maxPayload: 262144,
      handshakeTimeout: 10000,
    });
    const seen = new Set<string>();
    let pending = 0;
    let finished = false;
    const finish = (error?: Error, value?: CodeResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.terminate();
      if (error) reject(error);
      else if (value) resolve(value);
      else reject(new Error('Invalid Code Mode result.'));
    };
    const abort = () => finish(new Error('Code Mode was cancelled.'));
    const timer = setTimeout(() => finish(new Error('Code Mode timed out.')), request.timeoutMs + 10000);
    socket.on('error', () => finish(new Error('Code Mode runner connection failed.')));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    socket.on('open', () => socket.send(JSON.stringify({ type: 'start', ...request })));
    socket.on('close', () => finish(new Error('Code Mode runner disconnected.')));
    const receive = async (data: WebSocket.RawData) => {
      try {
        if (finished) return;
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.type === 'call') {
          const { id, name, args } = message;
          if (
            typeof id !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
            seen.has(id) ||
            typeof name !== 'string' ||
            !/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(name) ||
            seen.size >= 20 ||
            pending >= 4
          ) {
            throw new Error('Invalid Code Mode call.');
          }
          seen.add(id);
          pending++;
          let reply: Record<string, unknown>;
          try {
            reply = { type: 'reply', id, ok: true, value: await invoke({ id, name, args }) };
          } catch (error) {
            reply = {
              type: 'reply',
              id,
              ok: false,
              code: safeCode(error),
              error: 'Tool call failed; inspect error.code.',
            };
          } finally {
            pending--;
          }
          if (!finished && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(reply));
        } else if (message.type === 'complete' && pending === 0) {
          if (
            Buffer.byteLength(JSON.stringify(message.result ?? null)) > 16384 ||
            !Array.isArray(message.logs) ||
            message.logs.some((log) => typeof log !== 'string') ||
            Buffer.byteLength(JSON.stringify(message.logs)) > 16384
          ) {
            throw new Error('Code Mode output limit exceeded.');
          }
          const timings: Record<string, number> = {};
          if (message.timings && typeof message.timings === 'object') {
            for (const key of ['containerCreateMs', 'containerRunMs', 'containerCleanupMs']) {
              const value = (message.timings as Record<string, unknown>)[key];
              if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 120000)
                throw new Error('Invalid Code Mode timings.');
              timings[key] = value;
            }
          }
          finish(undefined, { result: message.result ?? null, logs: message.logs as string[], timings });
        } else if (message.type === 'error') {
          throw Object.assign(new Error('Code Mode execution failed.'), { code: safeCode(message) });
        } else throw new Error('Code Mode execution failed.');
      } catch (error) {
        finish(error instanceof Error ? error : new Error('Invalid Code Mode response.'));
      }
    };
    socket.on('message', receive);
  });
}
