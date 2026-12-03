// SPDX-License-Identifier: Apache-2.0
import type { ServerResponse } from 'node:http';

/** Transport-only keepalive: native chat parses JSON data frames, not SSE comments. */
export function startCodeModeHeartbeat(response: ServerResponse) {
  const stop = () => {
    clearInterval(timer);
    response.off('close', stop);
    response.off('finish', stop);
  };
  const timer = setInterval(() => {
    if (response.destroyed || response.writableEnded) return stop();
    // Never commit headers before the native action has authenticated and opened its SSE response.
    if (
      response.headersSent &&
      String(response.getHeader('Content-Type')).startsWith('text/event-stream') &&
      !response.writableNeedDrain
    ) {
      response.write('data: {"type":"orchestrator_heartbeat"}\n\n');
    }
  }, 15000);
  timer.unref();
  response.once('close', stop);
  response.once('finish', stop);
  return stop;
}
