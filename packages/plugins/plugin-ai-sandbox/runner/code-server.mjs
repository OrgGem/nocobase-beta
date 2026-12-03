import { WebSocketServer, WebSocket } from 'ws';
import { timingSafeEqual } from 'node:crypto';
import { validateCodeJob } from './code-protocol.mjs';
import { executeCodeContainer } from './code-container.mjs';
import { safeCode } from './runtime/code-errors.cjs';

export function attachCodeServer(
  server,
  { authorization, image, runtime, acquire, release, executeCode = executeCodeContainer },
) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 2200000, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    const supplied = Buffer.from(req.headers.authorization ?? '');
    if (
      req.url !== '/v1/code' ||
      supplied.length !== authorization.length ||
      !timingSafeEqual(supplied, authorization)
    ) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    const controller = acquire();
    if (!controller) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      return;
    }
    let transferred = false;
    socket.once('close', () => {
      if (!transferred) release(controller);
    });
    sockets.handleUpgrade(req, socket, head, (ws) => {
      transferred = true;
      const replies = new Map();
      let started = false;
      let running = false;
      let released = false;
      const cleanup = () => {
        if (released) return;
        released = true;
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', onAbort);
        release(controller);
      };
      const cancel = () => {
        controller.abort();
        for (const pending of replies.values()) pending.reject(new Error('Sandbox disconnected'));
        replies.clear();
        ws.terminate();
        if (!running) cleanup();
      };
      const timer = setTimeout(cancel, 40000);
      const onAbort = () => {
        ws.terminate();
        for (const pending of replies.values()) pending.reject(new Error('Sandbox cancelled'));
        replies.clear();
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });
      ws.on('close', cancel);
      ws.on('error', cancel);
      const send = (value) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
      };
      const receive = async (raw) => {
        try {
          const message = JSON.parse(raw.toString());
          if (!started) {
            const request = validateCodeJob(message);
            started = true;
            running = true;
            const deadline = setTimeout(cancel, request.timeoutMs);
            try {
              const result = await executeCode(request, {
                image,
                runtime,
                signal: controller.signal,
                invoke: (call) =>
                  new Promise((resolve, reject) => {
                    if (replies.has(call.id) || controller.signal.aborted)
                      return reject(new Error('Invalid sandbox call'));
                    replies.set(call.id, { resolve, reject });
                    send(call);
                  }),
              });
              send(result);
              ws.close();
            } finally {
              clearTimeout(deadline);
              running = false;
              cleanup();
            }
          } else {
            const pending = replies.get(message.id);
            if (!pending || message.type !== 'reply' || typeof message.ok !== 'boolean')
              throw new Error('Invalid reply');
            replies.delete(message.id);
            pending.resolve(message);
          }
        } catch (error) {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(JSON.stringify({ type: 'error', code: safeCode(error?.code) }), cancel);
          else cancel();
        }
      };
      ws.on('message', receive);
    });
  });
}
